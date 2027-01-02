import { Buffer } from 'node:buffer';
import { execFileSync as exSync } from 'node:child_process';
import { hash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  canonicalizeJcs as jcs,
  loadAndVerifyQualificationBundle as loadBun,
  parseStrictJson as pJson,
  readRegularNonSymlinkWorktreeFile as rdWt,
  resolveSafeWorktreePath as safeWt,
  sha256Hex as sha256,
  validateAndParseNpmTarballSync as pTar,
  verifyQualificationBundle as verBun,
} from './verify-qualification-bundle.mjs';
function trustedReleaseTool(worktree, suppliedEnv, name) {
  const env = suppliedEnv ?? PENV,
    root = worktree ? rp(worktree) : null,
    temp = rp(tmpdir());
  const outside = (candidate) => (!root || isOut(root, candidate)) && isOut(temp, candidate);
  const trustedInstallation = (candidate) => {
    const p = candidate.replace(/\\/g, '/').toLowerCase();
    return (
      p.startsWith('/opt/hostedtoolcache/') ||
      p.startsWith(
        '/action\
s-runner/_work/_tool/',
      ) ||
      p.startsWith('/usr/local/lib/node_modules/') ||
      p.startsWith('/usr/local/bin/') ||
      p.startsWith('/opt/homebrew/') ||
      p.startsWith('/home/linuxbrew/.linuxbrew/') ||
      p.startsWith('/usr/bin/') ||
      p.startsWith('/bin/') ||
      p.startsWith('/usr/local/n/') ||
      p.startsWith('/usr/share/nodejs/') ||
      /^[a-z]:\/program files(?: \(x86\))?\//.test(p) ||
      /^[a-z]:\/windows\/system32\//.test(p)
    );
  };
  const trustedChain = (candidate) => chkChain(candidate);
  const trusted = (candidate, executable = true) =>
    tryQ(() => {
      if (!candidate || !isAbs(candidate) || !outside(candidate)) return null;
      const real = rp(candidate),
        stat = lSt(real);
      if (!isFile(stat) || !outside(real) || (UID !== null && ((stat.u !== 0 && stat.u !== UID) || (stat.m & 18) !== 0))) return null;
      trustedChain(dn(candidate));
      trustedChain(dn(real));
      if (executable && !WIN) accS(real, X_OK);
      return real;
    });
  const dirs = [],
    seen = new Set(),
    raw = env.PATH ?? (WIN ? env.Path : undefined) ?? PENV.PATH ?? PENV.Path ?? '';
  for (const entry of str(raw).split(DELIM)) {
    const dir = WIN ? entry.replace(/^"+|"+$/g, '') : entry;
    if (!dir || !isAbs(dir) || !outside(dir)) continue;
    const real = tryQ(() => {
      const value = rp(dir);
      if (!isDir(lSt(value)) || !outside(value) || seen.has(value)) return null;
      trustedChain(dir);
      trustedChain(value);
      return value;
    });
    if (real) {
      dirs.push(real);
      seen.add(real);
    }
  }
  const nodeDir = tryQ(() => rp(dn(process.execPath)));
  if (nodeDir && !seen.has(nodeDir) && isAbs(nodeDir) && outside(nodeDir) && isDir(lOpt(nodeDir)) && (trustedInstallation(nodeDir) || trustedInstallation(dn(process.execPath)))) {
    if (
      tryQ(() => {
        trustedChain(nodeDir);
        return true;
      })
    ) {
      dirs.push(nodeDir);
      seen.add(nodeDir);
    }
  }
  const safePath = dirs.join(DELIM);
  const find = (names) => {
    for (const dir of dirs)
      for (const leaf of names) {
        const candidate = trusted(pj(dir, leaf));
        if (candidate) return candidate;
      }
    return null;
  };
  const node = () => trusted(process.execPath) ?? find(WIN ? ['node.exe'] : ['node']);
  if (name === 'gh') {
    const bin = find(WIN ? ['gh.exe'] : ['gh']);
    must(bin, 'Unable to locate trusted system GitHub CLI executable');
    return { bin, args: [], safePath };
  }
  const nodeBin = node();
  const npmBin = find(WIN ? ['npm.exe', 'npm.cmd'] : ['npm']) ?? (nodeBin ? (trusted(pj(dn(nodeBin), 'npm')) ?? trusted(pj(dn(nodeBin), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), false)) : null);
  must(nodeBin, 'Unable to locate trusted system Node executable');
  must(npmBin, 'Unable to locate trusted system npm executable; install npm in a directory whose parents are not group- or world-writable');
  if (WIN && lc(npmBin).endsWith('.cmd')) {
    const candidates = [pj(dn(npmBin), 'node_modules', 'npm', 'bin', 'npm-cli.js'), pj(dn(npmBin), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
    const npmCli = candidates.map((candidate) => trusted(candidate, false)).find(Boolean);
    must(npmCli, 'Unable to locate trusted system npm CLI script');
    return { bin: nodeBin, args: [npmCli], safePath };
  }
  const resolvedNodeDir = dn(nodeBin);
  if (lc(npmBin).endsWith('npm-cli.js'))
    return {
      bin: nodeBin,
      args: [npmBin],
      safePath: [resolvedNodeDir, ...dirs.filter((dir) => dir !== resolvedNodeDir)].join(DELIM),
    };
  return {
    bin: npmBin,
    args: [],
    safePath: [resolvedNodeDir, ...dirs.filter((dir) => dir !== resolvedNodeDir)].join(DELIM),
  };
}
function releaseToolEnv(suppliedEnv, name, safePath) {
  const keys = sp(
    'PATH HOME TMPDI\
R TMP TEMP SYSTEMROOT COMSPEC WINDIR USERPROFILE APPDATA LOCALAPPDATA PROGRAMFILES PROGRAMFILES(X86) SystemRoot ComSpec WinDir ProgramFiles PATHEXT USER LOGNAME LANG LC_ALL HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy',
  );
  const env = cpEnv({}, suppliedEnv, keys);
  if (name === 'npm') {
    for (const key of ['npm_config_registry', 'NPM_CONFIG_REGISTRY']) {
      const value = suppliedEnv?.[key] ?? PENV[key];
      if (hasTxt(value)) env[key] = normReg(value, key);
    }
  }
  if (name === 'publish') {
    cpEnv(
      env,
      suppliedEnv,
      sp(
        'ACTIONS_I\
D_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL',
      ),
    );
    const provenance = suppliedEnv ?? PENV;
    for (const key of sp(
      'CI GITHUB_ACTIONS GITHUB_REPOSITORY GITHUB_REPOSITORY_ID GITHUB_REPOSITORY_OWNER GITHUB_REPOSITORY_OWNER_ID GITHUB_RUN_ID GITHUB_RUN_ATTEMPT GITHUB_WORKFLOW GITHUB_WORKFLOW_REF GITHUB_SERVER_URL GITHUB_SHA GITHUB_REF GITHUB_REF_TYPE GITHUB_REF_NAME GITHUB_EVENT_NAME RUNNER_ENVIRONMENT',
    )) {
      if (isStr(provenance[key])) env[key] = provenance[key];
    }
    validatePublicationProvenance(provenance, provenance[KC]);
  }
  if (WIN) env.NoDefaultCurrentDirectoryInExePath = '1';
  env.PATH = safePath;
  return env;
}
function validatePublicationProvenance(env, headSha) {
  if (!env) return;
  const github = env.GITHUB_ACTIONS === 'true';
  const ref = env.GITHUB_REF;
  if (github || hasTxt(ref)) {
    must(ref === 'refs/heads/develop', 'npm provenance GITHUB_REF must be refs/heads/develop');
    if (isDef(env.GITHUB_REF_TYPE)) must(env.GITHUB_REF_TYPE === 'branch', 'npm provenance GITHUB_REF_TYPE must be branch');
    if (isDef(env.GITHUB_REF_NAME))
      must(
        env.GITHUB_REF_NAME ===
          'dev\
elop',
        'npm provenance GITHUB_REF_NAME must be develop',
      );
  }
  if (github) {
    must(reqSha(env.GITHUB_SHA, 'GITHUB_SHA') === headSha, 'npm provenance GITHUB_SHA mismatch');
    for (const key of [KC, KB]) must(reqSha(env[key], key) === headSha, `npm provenance ${key} mismatch`);
  }
  if (hasTxt(env.GITHUB_WORKFLOW_REF)) {
    must(env.GITHUB_WORKFLOW_REF.endsWith('@refs/heads/develop'), 'npm provenance GITHUB_WORKFLOW_REF must target refs/heads/develop');
  }
}
function withPinnedStageDir(src, fn) {
  src = pres(src);
  const parent = dn(src),
    parentStat = pinD(parent),
    leaf = chkB(bn(src)),
    initial = lOpt(src),
    binding = getBind(src)[1];
  if (binding) {
    reqIno(parentStat, binding.pd, binding.pi, () => badPar(src));
    reqIno(initial, binding.dd, binding.di, () => badDir(src));
  }
  return inPar(parent, parentStat.dev, parentStat.ino, src, (ctx) =>
    ctx.inD(leaf, (fd, dirStat) => {
      if (initial && !sameD(dirStat, initial)) badDir(src);
      const pin = () => {
        if (!sameD(lOpt(parent), parentStat)) badPar(src);
        reqIno(fSt(ctx.pFd), parentStat.dev, parentStat.ino, () => badPar(src));
        reqIno(fSt(fd), dirStat.dev, dirStat.ino, () => badDir(src));
        reqIno(lSt('.'), dirStat.dev, dirStat.ino, () => badDir(src));
        reqIno(lOpt(src), dirStat.dev, dirStat.ino, () => badDir(src));
      };
      pin();
      const result = fn(pin);
      pin();
      return result;
    }),
  );
}
function readDownloadedStageFiles(src) {
  return withPinnedStageDir(src, (pin) => {
    const names = lsS('.').sort();
    pin();
    must(names.length <= 4, E_SF);
    const stats = new Map();
    for (const name of names) {
      stats.set(name, stageFileStat(name));
      pin();
    }
    must(names.length === 4 && names.includes(MF) && names.includes(BF), E_SF);
    chkStageSizes((n) => stats.get(n));
    const manifest = rdPin(MF, src, stats.get(MF), DL_M);
    pin();
    const parsed = pMan(utf8(manifest));
    must(isSet(names, parsed), E_SF);
    const files = chkStageSizes((n) => stats.get(n), parsed).slice(1);
    return { manifest: parsed, files: [[MF, manifest], ...readPinnedFiles(src, stats, files, pin, manifest.byteLength)] };
  });
}
const {
    accessSync: accS,
    closeSync: clS,
    fchmodSync: fchS,
    fstatSync: fstS,
    fsyncSync: fsyS,
    linkSync: lnkS,
    lstatSync: lstS,
    mkdirSync: mkdS,
    mkdtempSync: mktS,
    openSync: opS,
    readFileSync: rfS,
    readSync: rdS,
    readdirSync: lsS,
    renameSync: rnS,
    rmdirSync: rmdS,
    unlinkSync: ulS,
    writeFileSync: wfS,
  } = fs,
  { basename: bn, delimiter: DELIM, dirname: dn, isAbsolute: isAbs, join: pj, parse: pPrs, posix: pPx, relative: pRel, resolve: pres, sep: SEP, win32: pWn } = path,
  { argv: PAV, chdir: cd, cwd: gCwd, env: PENV, exit: pEx, kill: pKill, pid: PID, platform: PLAT, stderr: PERR } = process,
  { isArray: isArr } = Array,
  { entries: oEnt, fromEntries: fromEnt, hasOwn, keys: oKeys } = Object,
  num = Number,
  str = String,
  isBuf = Buffer.isBuffer,
  toBuf = Buffer.from,
  enc = encodeURIComponent,
  now = Date.now,
  sp = (s) => s.split(' '),
  tryQ = (f) => {
    try {
      return f();
    } catch {
      void 0;
    }
  },
  DEF_ROOT = pres(fileURLToPath(new URL('..', import.meta.url))),
  BF = 'v1-qualification-bundle.json',
  QD = 'docs/qualification',
  BREL = `${QD}/${BF}`,
  HREL = 'scripts/run-qualification.mjs',
  MF = 'release-stage-manifest.json',
  KPJ = 'package.json',
  KOWN = 'owner.json',
  KSTL = 'stale.lock',
  MP = '.missionspec-',
  PF_P = `${MP}stage-prev-`,
  PF_B = `${MP}\
stage-build-`,
  PF_D = `${MP}dl-stage-`,
  [KC, KB, KS, K_RT, K_RN, K_IT, K_RSD, K_RWR, K_GR0] = sp('CANDIDATE_COMMIT_SHA TRUSTED_PROTECTED_BASE_SHA GITHUB_SHA GITHUB_REF_TYPE GITHUB_REF_NAME INPUT_RELEASE_TAG RELEASE_STAGE_DIR RELEASE_WORKTREE_ROOT GITHUB_REPOSITORY'),
  OCT = 'application/octet-stream',
  M_KEYS = sp('packageName packageVersion githubRepo expectedTag headCommit qualificationBundleSha256'),
  [K_PN, K_PV, K_GR, K_ET, HEAD_COMMIT_KEY, QUALIFICATION_BUNDLE_SHA_KEY] = M_KEYS,
  [K_PJ, K_CF, K_EX, K_FN, K_SD, K_DG, K_RR, K_TP] = sp(
    'packageJsonSha256 checksumFilen\
ame execFileImpl filename stageDir digests realRoot tarballPath',
  ),
  [K_SN, K_UN, K_GN, K_GC] = sp('snapshotDir userNpmrcPath globalNpmrcPath ghConfigDir'),
  R_KEYS = [...M_KEYS, K_PJ],
  J_IDS = sp('parentDev parentIno oldDirDev oldDirIno nextDirDev nextDirIno'),
  J_KEYS = ['version', ...J_IDS, ...sp('finalLeaf backupLeaf nextLeaf expectedManifestSha256')],
  [S_PK, S_SN, S_PG] = sp('pack stage-npm publish-github'),
  E_QB = 'Qualification bundle mismatch',
  E_SF = 'Unexpected stage files',
  E_EX = 'EEXIST',
  A_VE = 'verified-existing',
  DEV_P =
    '\
/dev/missionspec-empty-',
  DEV_G = `${DEV_P}global-npmrc`,
  DEV_H = `${DEV_P}gh-config`,
  shaNm = (f) => `${f}.sha256`,
  rTagOf = (t) => `refs/tags/${t}`,
  ID_RE = /^-?\d+$/,
  REC_MS = 3e4,
  MAX_C = 16 * 1024 * 1024,
  MAX_B = 64 * 1024 * 1024,
  DL_M = 65536,
  DL_C = 4096,
  DL_B = 4 * 1024 * 1024,
  DL_T = 32 * 1024 * 1024,
  DL_A = 36 * 1024 * 1024,
  REG = 'https://registry.npmjs.org',
  ALLOWED_KEYS = new Set(['schemaVersion', ...M_KEYS, K_FN, K_CF, K_DG]),
  SEM_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
  TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
  SHA_RE = /^[0-9a-f]{40}$/i,
  H40_RE = /^[0-9a-f]{40}$/,
  H64_RE = /^[0-9a-f]{64}$/i,
  TGZ_RE = /^[a-z0-9._-]+\.tgz$/i,
  NM_RE = /^[a-zA-Z0-9._-]+$/,
  SL_RE = /^[A-Za-z0-9_.-]+$/,
  GC = '([A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+?)(?:\\.git)?',
  PKG_GH = new RegExp(`^(?:git\\+)?https:\\/\\/github\\.com\\/${GC}\\/?$`),
  SSH_GH = new RegExp(`^git@github\\.com:${GC}$`),
  GH_AL = sp('PATH HOME TMPDIR TMP TEMP SYSTEMROOT COMSPEC WINDIR'),
  GIT_AL = [...GH_AL, ...sp('USER LOGNAME LANG LC_ALL SSH_AUTH_SOCK')],
  STEPS = new Set([S_PK, S_SN, S_PG]),
  FSC = fs.constants,
  { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL, X_OK } = FSC,
  NOF = FSC.O_NOFOLLOW ?? 0,
  DIR_F = O_RDONLY | NOF | (FSC.O_DIRECTORY ?? 0),
  EXCL_W = O_WRONLY | O_CREAT | O_EXCL | NOF,
  BIG = { bigint: true },
  BINDS = new Map(),
  WIN = PLAT === 'win32',
  DEV_N = WIN ? 'NUL' : '/dev/null',
  UID = !WIN ? (process.getuid?.() ?? null) : null,
  rp = (p) => fs.realpathSync.native(p),
  eMsg = (e) => (e instanceof Error ? e.message : str(e)),
  eCode = (e) => e?.code ?? '',
  rHex = (n = 6) => randomBytes(n).toString('hex'),
  exOf = (o) => o?.[K_EX] ?? exSync,
  toSt = (s) => ({
    dev: str(s.dev),
    ino: str(s.ino),
    m: num(s.mode),
    u: num(s.uid),
    nl: num(s.nlink),
    sz: num(s.size),
    ms: num(s.mtimeMs),
    ns: str(s.mtimeNs),
    d: s.isDirectory(),
    f: s.isFile(),
    sy: s.isSymbolicLink(),
    ch: s.isCharacterDevice(),
  }),
  lSt = (p) => toSt(lstS(p, BIG)),
  fSt = (fd) => toSt(fstS(fd, BIG)),
  fail = (m = 'x') => {
    throw Error(m);
  },
  must = (c, m) => {
    if (!c) fail(m);
  },
  badId = (k, p) => fail(`Stage ${k}directory identity changed: ${p}`),
  badPar = (p) => badId('parent ', p),
  badDir = (p) => badId('', p),
  badJrn = () => fail('Unrecognized or conflicting stage replacement state'),
  isStr = (v) => typeof v === 'string',
  isObj = (v) => !!v && typeof v === 'object' && !isArr(v),
  isDef = (v) => v !== undefined,
  lc = (s) => s.toLowerCase(),
  trimS = (v) => (isStr(v) ? v.trim() : ''),
  hasTxt = (v) => !!trimS(v),
  reOk = (v, r) => isStr(v) && r.test(v),
  jStr = JSON.stringify,
  utf8 = (b) => b.toString('utf8'),
  pUtf8 = (b, f) => pJson(utf8(b), f),
  isH40 = (v) => reOk(v, H40_RE),
  isH64 = (v) => reOk(v, H64_RE),
  isSha = (v) => reOk(v, SHA_RE),
  isSem = (v) => reOk(v, SEM_RE),
  posI = (v) => Number.isInteger(v) && v > 0,
  isDir = (s) => !!(s && !s.sy && s.d),
  isFile = (s) => !!(s && !s.sy && s.f),
  badU = (s) => UID !== null && s.u !== UID,
  badM = (s, m) => !WIN && (s.m & 4095) !== m,
  okF = (s) => isFile(s) && !badU(s),
  eqIno = (a, b) => a.dev === b.dev && a.ino === b.ino,
  sameF = (a, b) => isFile(a) && isFile(b) && eqIno(a, b) && a.sz === b.sz && a.ns === b.ns,
  dIno = (s, d, i) => isDir(s) && s.dev === d && s.ino === i,
  sameD = (a, b) => isDir(a) && isDir(b) && eqIno(a, b),
  reqIno = (s, d, i, onB = badJrn) => {
    if (!dIno(s, d, i)) onB();
  },
  sameId = (a, b) => R_KEYS.every((k) => a[k] === b[k]),
  cl0 = (fd) => {
    if (fd !== null) tryQ(() => clS(fd));
  },
  rmQ = (p) => tryQ(() => ulS(p)),
  chkB = (n) => (!isStr(n) || !n || n === '.' || n === '..' || /[\0\\/]/.test(n) || pPx.basename(n) !== n || pWn.basename(n) !== n ? fail(`Bad "${n}"`) : n),
  chkTgz = (f, l = 'tarball') => (reOk(f, TGZ_RE) ? f : fail(`Bad ${l} "${f}"`)),
  chkNm = (n, l = K_FN) =>
    reOk(n, NM_RE) &&
    n !==
      '\
.' &&
    n !== '..'
      ? n
      : fail(`Bad ${l} "${n}"`),
  lines = (s) =>
    str(s)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean),
  lOpt = (p) => {
    try {
      return lSt(p);
    } catch (e) {
      if (eCode(e) === 'ENOENT') return null;
      throw e;
    }
  },
  chkPrv = (s, l) => (!isDir(s) ? fail(`Bad dir "${l}"`) : badU(s) ? fail(`Bad owner "${l}"`) : !WIN && (s.m & 63) !== 0 ? fail(`Not 0700: ${l}`) : s),
  opDFd = (p, onB) => {
    const l = lOpt(p);
    if (!isDir(l)) onB();
    const fd = opS(p, DIR_F),
      s = fSt(fd);
    if (!sameD(s, l)) {
      cl0(fd);
      onB();
    }
    return [fd, s];
  },
  pinD = (p, exp) => {
    const [fd, s] = opDFd(p, () => fail(`Bad dir "${p}"`));
    cl0(fd);
    return exp && !sameD(s, exp) ? badDir(p) : s;
  },
  prvD = (p, l = p) => chkPrv(pinD(p), l),
  onFFd = (p, fl, st, onB, fn) => {
    let fd = null;
    try {
      fd = opS(p, fl | NOF);
      const f = fSt(fd);
      return sameF(f, st) ? fn(fd, f) : onB();
    } finally {
      cl0(fd);
    }
  },
  optD = (p, s) => sameD(lOpt(p), s),
  optF = (p, s) => sameF(lOpt(p), s),
  inPar = (pp, pD, pI, ep, fn) => {
    const cwd0 = gCwd(),
      fds = new Set(),
      bp = () => badPar(ep),
      bd = () => badDir(ep),
      mS = (a, b, onB = bd) => {
        if (!sameD(a, b)) onB();
      },
      cD = (s, onB) => mS(lSt('.'), s, onB),
      opD = (p, onB = bd) => {
        const r = opDFd(p, onB);
        fds.add(r[0]);
        return r;
      },
      cFd = (fd) => {
        fds.delete(fd);
        cl0(fd);
      },
      inD = (l, cb, onB = bd) => {
        const [fd, s] = opD(l, onB),
          par = lSt('.');
        cd(l);
        try {
          cD(s, onB);
          return cb(fd, s);
        } finally {
          cd('..');
          cD(par, bp);
          cFd(fd);
        }
      };
    let ok = false;
    try {
      const [pFd, pSt] = opD(pp, bp);
      reqIno(pSt, pD, pI, bp);
      cd(pp);
      cD(pSt, bp);
      const rmdirEmptyPin = (l, exp, fd0 = pFd) => {
          cD(pSt, bp);
          reqIno(lOpt(l), exp.dev, exp.ino);
          inD(
            l,
            (_f, s) => {
              if (!sameD(s, exp) || lsS('.').length) badJrn();
            },
            badJrn,
          );
          reqIno(lOpt(l), exp.dev, exp.ino);
          try {
            rmdS(l);
          } catch {
            badJrn();
          }
          fsyCleanup(fd0);
        },
        r = fn({ pFd, pSt, cwd0, opD, cFd, inD, cD, mS, rmE: rmdirEmptyPin });
      cd(cwd0);
      ok = true;
      return r;
    } finally {
      for (const fd of fds) cl0(fd);
      if (!ok) tryQ(() => cd(cwd0));
    }
  },
  cpEnv = (d, s, ks) => {
    for (const k of ks) {
      const v = s?.[k] ?? PENV[k];
      if (isStr(v)) d[k] = v;
    }
    return d;
  },
  fsyFd = (fd) => {
    // Windows cannot fsync directory descriptors; opening and closing them still propagates failures.
    if (!WIN) fsyS(fd);
  },
  fsyCleanup = (fd) => {
    try {
      fsyFd(fd);
    } catch (e) {
      if (!sp('EINVAL EBADF ENOTSUP').includes(eCode(e))) throw e;
    }
  },
  fsyJrn = (fd, leaf) => {
    try { fsyS(fd); }
    catch (e) {
      if (!WIN || !sp('EINVAL ENOTSUP EISDIR EPERM').includes(eCode(e))) throw e;
      const file = opS(leaf, O_RDWR | NOF);
      try { fsyS(file); } finally { cl0(file); }
    }
  },
  fsyDir = (p) => {
    const fd = opS(p, DIR_F);
    try {
      fsyFd(fd);
    } catch (e) {
      cl0(fd);
      throw e;
    }
    clS(fd);
  },
  isOut = (r, p) => {
    const x = pRel(r, p);
    return !!x && (x === '..' || x.startsWith(`..${SEP}`) || isAbs(x));
  },
  chkRD = (s, p) => must(isDir(s), `${s?.sy ? 'Symlink is not permitted' : 'Non-directory'} in "${p}"`),
  chkChain = (pD) => {
    must(hasTxt(pD), 'Bad parent');
    const res = pres(pD),
      { root } = pPrs(res),
      sg = res.slice(root.length).split(SEP).filter(Boolean),
      ch = [];
    let cur = root;
    for (let i = -1; i < sg.length; i++) {
      if (i >= 0) cur = pj(cur, sg[i]);
      const s = lSt(cur);
      chkRD(s, pD);
      if (UID !== null) {
        must(s.u === 0 || s.u === UID, `Bad owner "${cur}"`);
        must((s.m & 18) === 0 || (s.m & 512) !== 0, `Non-sticky "${cur}"`);
      }
      ch.push([cur, s.dev, s.ino]);
    }
    return ch;
  },
  resGit = (wt, s = PENV) => {
    const wR = wt ? rp(wt) : null,
      tR = rp(tmpdir()),
      okO = (p) => (!wR || isOut(wR, p)) && isOut(tR, p),
      sf = [],
      sn = new Set(),
      rP = s?.PATH ?? (WIN ? s?.Path : undefined) ?? PENV.PATH ?? PENV.Path ?? '';
    let gB = null;
    for (const rw of str(rP).split(DELIM)) {
      const e = WIN ? rw.replace(/^"+|"+$/g, '') : rw,
        dR =
          e && isAbs(e) && isDir(lOpt(e))
            ? tryQ(() => {
                const x = rp(e);
                return (!sn.has(x) && okO(x) && (chkChain(x), x)) || null;
              })
            : null;
      if (!dR) continue;
      sn.add(dR);
      sf.push(dR);
      if (gB) continue;
      for (const nm of WIN ? ['git.exe', 'git'] : ['git'])
        tryQ(() => {
          const c = pj(dR, nm);
          if (!gB && lOpt(c) && (!WIN ? (accS(c, X_OK), 1) : 1)) {
            const rB = rp(c),
              bs = lSt(rB);
            if (isFile(bs) && (UID === null || ((bs.u === 0 || bs.u === UID) && (bs.m & 18) === 0)) && okO(rB)) {
              chkChain(dn(rB));
              gB = rB;
            }
          }
        });
    }
    must(gB, 'Unable to locate trusted system Git executable');
    return { gitBin: gB, safePath: sf.join(DELIM) };
  },
  gitCtx = (wt, s = PENV) => {
    const { gitBin, safePath } = resGit(wt, s),
      env = cpEnv(
        {
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: DEV_N,
          GIT_ATTR_NOSYSTEM: '1',
          GIT_OPTIONAL_LOCKS: '0',
          ...(WIN ? { NoDefaultCurrentDirectoryInExePath: '1' } : {}),
        },
        s,
        GIT_AL,
      );
    env.PATH = safePath;
    return { gitBin, env };
  },
  createSanitizedReleaseGitEnv = (s = PENV, wt) => gitCtx(wt, s).env,
  unG = (r, g) => (g?.gitBin ? g : gitCtx(r, g)),
  runC = (ex, b, a, d, e, x) =>
    ex(b, a, {
      cwd: d,
      encoding: 'utf8',
      shell: false,
      maxBuffer: MAX_C,
      ...(e ? { env: e } : {}),
      ...x,
    }),
  runIn = (ex, b, a, d, e, input) => runC(ex, b, a, d, e, { input }),
  gitTxt = (ex, r, a, g) => {
    const c = unG(r, g);
    return str(runC(ex, c.gitBin, a, r, c.env)).trim();
  },
  runBuf = (ex, b, a, d, e, maxBuffer = MAX_B) => {
    const o = ex(b, a, { cwd: d, shell: false, maxBuffer, ...(e ? { env: e } : {}) });
    return isBuf(o) ? o : o instanceof Uint8Array ? toBuf(o) : isStr(o) ? toBuf(o, 'utf8') : fail(`Bad ${b}`);
  },
  gitShowSha256 = (ex, r, a, g) => {
    const c = unG(r, g);
    return sha256(runBuf(ex, c.gitBin, a, r, c.env));
  },
  chkBound = (c, wt) => {
    must(hasTxt(c), 'Bad path');
    const r = pres(c),
      s = (chkChain(dn(r)), lOpt(r));
    if (s) chkRD(s, c);
    must(!wt || isOut(rp(wt), r), `Inside worktree: ${c}`);
    return r;
  },
  chkPrivExt = (d, wt) => (chkBound(d, wt), chkPrv(lSt(d), d)),
  setBind = (k, pp, pSt, l, dSt, wt) =>
    BINDS.set(k, {
      p: pp,
      pd: pSt.dev,
      pi: pSt.ino,
      l,
      dd: dSt.dev,
      di: dSt.ino,
      w: wt ? rp(wt) : undefined,
    }),
  unBind = (a, b) => {
    BINDS.delete(a);
    BINDS.delete(b);
  },
  tmpPar = (wt, pIn) => {
    const raw = pIn ?? tmpdir();
    must(hasTxt(raw), 'Bad temp');
    const r = rp(raw);
    chkChain(r);
    return chkBound(r, wt);
  },
  mkTmpStg = (wt, pIn) => mkSib(tmpPar(wt, pIn), `${MP}rel-`, wt),
  getBind = (r) => {
    if (BINDS.has(r)) return [r, BINDS.get(r)];
    const x = tryQ(() => rp(chkBound(r)));
    return x && BINDS.has(x) ? [x, BINDS.get(x)] : [null, null];
  },
  bindDir = (d, wt, expP) => {
    chkPrivExt(d, wt);
    const r = rp(d),
      pp = dn(r);
    setBind(r, pp, pinD(pp, expP), chkB(bn(r)), prvD(r), wt);
    return r;
  },
  chkBDir = (d, wt) => {
    const s = chkPrivExt(d, wt);
    if (getBind(pres(d))[1]) inStg(d, () => {});
    return s;
  },
  chkSz = (s, n, m) => {
    if (isDef(m)) must(s.sz <= m, `Size>${m}: ${n}`);
  },
  stageFileStat = (n, optional = false) => {
    chkNm(n);
    const s = optional ? lOpt(n) : lSt(n);
    if (!s && optional) return null;
    must(!s.sy, `Symlink is not permitted at "${n}"`);
    must(s.f, `Bad "${n}"`);
    return s;
  },
  chkStageSizes = (stat, m, optionalManifest = false) => {
    const files = [
        [MF, DL_M],
        ...(m
          ? [
              [m[K_CF], DL_C],
              [BF, DL_B],
              [m[K_FN], DL_T],
            ]
          : []),
      ],
      sizes = files.map(([n, cap]) => {
        const s = stat(n);
        if (!s && optionalManifest && n === MF) return 0;
        chkSz(s, n, cap);
        return s.sz;
      });
    if (m) must(sizes.reduce((total, size) => total + size, 0) <= DL_A, 'Size');
    return files;
  },
  readPinnedFiles = (src, stats, files, pin, total = 0) => {
    const result = [];
    for (const [name, cap] of files) {
      pin();
      const remaining = DL_A - total;
      must(remaining >= 0, 'Size');
      const bytes = rdPin(name, src, stats.get(name), Math.min(cap, remaining));
      total += bytes.byteLength;
      must(total <= DL_A, 'Size');
      result.push([name, bytes]);
      pin();
    }
    for (const [name, stat] of stats) if (!optF(name, stat)) badDir(src);
    pin();
    return result;
  },
  rdPin = (n, ep, exp, maxB) => {
    chkB(n);
    const s = exp ?? lSt(n);
    if (!isFile(s) || (exp && !optF(n, exp))) {
      if (exp) badDir(ep);
      fail(`Bad "${n}"`);
    }
    chkSz(s, n, maxB);
    return onFFd(
      n,
      O_RDONLY,
      s,
      () => badDir(ep),
      (fd, f) => {
        chkSz(f, n, maxB);
        let b;
        if (isDef(maxB)) {
          const limit = f.sz + 1,
            buf = Buffer.allocUnsafe(limit);
          let used = 0;
          while (used < limit) {
            const count = rdS(fd, buf, used, limit - used, used);
            if (!count) break;
            used += count;
          }
          if (used > maxB) fail(`Size>${maxB}: ${n}`);
          if (used !== f.sz) badDir(ep);
          b = buf.subarray(0, used);
        } else b = rfS(fd);
        return sameF(fSt(fd), s) && optF(n, s) ? b : badDir(ep);
      },
    );
  },
  wrExcl = (n, c, m, rmE) => {
    let fd = null,
      cr = false;
    try {
      fd = opS(n, EXCL_W, m);
      cr = true;
      wfS(fd, c);
      fsyS(fd);
      if (!WIN) fchS(fd, m);
      const f = fSt(fd);
      cl0(fd);
      fd = null;
      const s = lSt(n);
      return isFile(f) && isFile(s) && eqIno(s, f) && s.sz === f.sz ? s : fail(`Bad "${n}"`);
    } catch (e) {
      cl0(fd);
      fd = null;
      if (cr && rmE) rmQ(n);
      throw e;
    } finally {
      cl0(fd);
    }
  },
  wrAtom = (l, c, m, o = {}) => {
    chkB(l);
    const tmp = `${l}.tmp-${PID}-${rHex()}`;
    let lv = false;
    try {
      const tSt = wrExcl(tmp, c, m, true);
      lv = true;
      o.afterTmp?.(tmp);
      must(optF(tmp, tSt), `Atomic "${l}"`);
      lnkS(tmp, l);
      o.afterLink?.(tSt);
      ulS(tmp);
      lv = false;
      return optF(l, tSt) ? lSt(l) : fail(`Atomic "${l}"`);
    } catch (e) {
      if (lv && !o.keepTmp) rmQ(tmp);
      throw e;
    }
  },
  rmPin = (e, s, ep, cD, cur) => {
    try {
      ulS(e);
    } catch (er) {
      if (!WIN || !sp('EPERM EACCES').includes(eCode(er)) || !isFile(s) || s.nl !== 1) throw er;
      onFFd(
        e,
        O_RDWR,
        s,
        () => badDir(ep),
        (fd) => fchS(fd, 384),
      );
      cD(cur);
      if (!sameF(lSt(e), s)) badDir(ep);
      ulS(e);
    }
  },
  inStg = (sd, fn, o = {}) => {
    must(hasTxt(sd), 'Bad path');
    const r = pres(sd),
      bd = () => badDir(r),
      bp = () => badPar(r),
      [bk, b] = getBind(r),
      unb = () => unBind(bk, r);
    must(b, o.msg ?? `Refusing unbound stage directory "${sd}"`);
    try {
      chkBound(r, b.w);
    } catch (e) {
      if (eCode(e) === 'ENOENT') bp();
      throw e;
    }
    if (dn(r) !== b.p || chkB(bn(r)) !== b.l) bd();
    return inPar(b.p, b.pd, b.pi, r, (x) => {
      const l0 = lOpt(b.l);
      if (!l0) return o.okGone ? fn({ r, unb, b, noL: 1, ...x }) : bd();
      const [dFd, dSt] = x.opD(b.l, bd),
        pin = () => {
          x.cD(dSt);
          reqIno(fSt(x.pFd), b.pd, b.pi, bp);
          reqIno(fSt(dFd), b.dd, b.di, bd);
        };
      [l0, dSt].forEach((s) => reqIno(chkPrv(s, r), b.dd, b.di, bd));
      cd(b.l);
      pin();
      const out = fn({ r, unb, b, dFd, dSt, pin, ...x });
      if (!o.dropL) pin();
      return out;
    });
  },
  wSha = (bytes) => ({ bytes, sha256: sha256(bytes) }),
  rdCap = (rt, rel, pfx, m) => {
    const p = safeWt(rp(rt), rel, pfx),
      d = dn(p),
      ps = pinD(d);
    return wSha(inPar(d, ps.dev, ps.ino, p, () => rdPin(chkB(bn(p)), p, undefined, m)));
  },
  rdAuto = (rt, rel, pfx, m) => (isDef(m) ? rdCap(rt, rel, pfx, m) : rdWt(rt, rel, pfx)),
  rdFile = (rt, rel, pfx, m) => {
    const r = hasTxt(rt) ? pres(rt) : '';
    return !r || !getBind(r)[1] ? rdAuto(rt, rel, pfx, m) : inStg(r, () => (!isDef(pfx) && hasTxt(rel) && !/[\\/]/.test(rel) ? wSha(rdPin(rel, r, undefined, m)) : rdAuto('.', rel, pfx, m)));
  },
  wrStage = (sd, fn, c, exp) => {
    chkNm(fn);
    const bs = isBuf(c) ? c : toBuf(c, 'utf8'),
      sh = exp ?? sha256(bs);
    return inStg(sd, ({ r, dFd }) => {
      const v = rdPin(fn, r, wrExcl(fn, bs, 292)),
        fp = pj(r, fn);
      must(sha256(v) === sh, `Digest "${fp}"`);
      fsyFd(dFd);
      return { path: fp, bytes: v, sha256: sh };
    });
  },
  cleanStage = (dir) => {
    inStg(
      dir,
      ({ r, unb, b, noL, pFd, pSt, dFd, dSt, inD, cFd, cD, mS }) => {
        if (noL) return unb();
        const emp = (cur) => {
          cD(cur);
          for (const n of lsS('.')) {
            const s = lSt(chkB(n));
            cD(cur);
            if (isDir(s)) {
              must(!badU(s), 'uid');
              inD(n, (_c, cS) => (mS(cS, s), emp(cS)));
              mS(lSt(n), s);
              rmdS(n);
            } else rmPin(n, s, r, cD, cur);
          }
        };
        emp(dSt);
        cd('..');
        chkBound(r, b.w);
        [lOpt(b.p), fSt(pFd), lSt('.')].forEach((s) => mS(s, pSt, () => badPar(r)));
        [fSt(dFd), lSt(b.l)].forEach((s) => mS(s, dSt));
        cFd(dFd);
        rmdS(b.l);
        unb();
      },
      { okGone: 1, msg: `Refusing to clean unbound directory "${dir}"`, dropL: 1 },
    );
  },
  artDig = (b) => ({
    sha256: sha256(b),
    sha1: hash('sha1', b, 'hex'),
    integrity: `sha512-${hash('sha512', b, 'base64')}`,
  }),
  eqDig = (a, b) => a.sha256 === b.sha256 && a.sha1 === b.sha1 && a.integrity === b.integrity,
  csLine = (s, f) => `${s}  ${chkTgz(f)}
`,
  normReg = (raw, src = 'registry') => {
    const bad = () => fail(`Bad npm registry in ${src}`);
    if (!hasTxt(raw)) bad();
    let u;
    try {
      u = new URL(raw.trim());
    } catch {
      bad();
    }
    return u.origin === REG && /^\/?$/.test(u.pathname) && !u.search && !u.hash && !u.username && !u.password ? REG : bad();
  },
  assertCanonicalNpmRegistryUrl = (u, s) => {
    normReg(u, s);
  },
  chkPub = (pkg) => {
    const pc = pkg.publishConfig;
    if (isDef(pc)) {
      must(isObj(pc), 'Bad');
      for (const [k, v] of oEnt(pc))
        if (k === 'registry' || k.endsWith(':registry')) normReg(v, `publishConfig.${k}`);
        else
          must(
            k ===
              'acc\
ess'
              ? v === 'public'
              : k === 'tag'
                ? hasTxt(v)
                : fail(`Unsupported publishConfig key "${k}"`),
            'Bad',
          );
    }
  },
  chkNpm = (rt, pkg, env) => {
    chkPub(pkg);
    const s = lOpt(safeWt(rp(rt), '.npmrc'));
    if (s) {
      must(isFile(s), 'Bad .npmrc');
      utf8(rdFile(rt, '.npmrc').bytes)
        .split(/\r?\n/)
        .forEach((l, i) => {
          const t = l.trim();
          if (t && !/^[#;]/.test(t) && /registry|^\/\/|\/\/[^/]+:|(?:^|:|_)(?:auth|token|password)/i.test(t) && !/^(?:@msn-control:)?registry=https:\/\/registry\.npmjs\.org\/?$/.test(t))
            fail(`Bad registry in .npmrc at line ${i + 1}`);
        });
    }
    for (const [k, v] of oEnt(env ?? {})) if (/^npm_config_(?:.*_)?registry$/i.test(k) && hasTxt(v)) normReg(v, k);
  },
  chkSl = (s, l) => {
    const p = hasTxt(s) ? s.split('/') : [];
    return p.length === 2 && !lc(p[1]).endsWith('.git') && p.every((x) => x && x !== '.' && x !== '..' && SL_RE.test(x)) ? s : fail(`Bad slug ${l}`);
  },
  mGh = (u, gp) => {
    const s = trimS(u);
    return !s || (!gp && s.startsWith('git+')) ? null : (PKG_GH.exec(s) ?? SSH_GH.exec(s));
  },
  ghSlug = (pkg, env) => {
    const r0 = isObj(pkg) ? (isStr(pkg.repository) ? pkg.repository : pkg.repository?.url) : '',
      m = mGh(r0, 1),
      repo = chkSl(
        m
          ? m[1]
          : fail(
              'Bad g\
ithub.com repository',
            ),
        'repo',
      ),
      gr = env?.[K_GR0];
    if (isDef(gr)) {
      must(isStr(gr) && (!gr.length || gr.trim()), `Bad ${K_GR0}`);
      if (gr.trim() && lc(chkSl(gr.trim(), K_GR0)) !== lc(repo)) fail(`${K_GR0} mismatch`);
    }
    return repo;
  },
  origSl = (u) => {
    const m = mGh(u, 0);
    return m ? chkSl(m[1], 'origin') : fail('Bad Origin remote URL');
  },
  rdPkg = (rt) => {
    const { bytes, sha256: sh } = rdFile(rt, KPJ),
      pkg = pUtf8(bytes, KPJ);
    return !isObj(pkg) || !hasTxt(pkg.name) || !isSem(pkg.version) ? fail('Bad pkg') : { pkg, sha256: sh };
  },
  reqSha = (v, n) => {
    const s = lc(trimS(v));
    return isSha(s) ? s : fail(`Invalid ${n}`);
  },
  hdSha = (ex, rt, g) => reqSha(gitTxt(ex, rt, ['rev-parse', 'HEAD'], g), 'HEAD'),
  gitRecord = (b) => {
    const s = utf8(b);
    return s.endsWith('\n') ? s.slice(0, -1).replace(/\r$/, '') : s;
  },
  gitRef = (s) => {
    const ref = s.replace(/^[ \t]+/, ''),
      invalid = !ref.startsWith('refs/') || ref === '@' || ref.endsWith('.') || ref.includes('..') || ref.includes('@{') || /[~^:?*]/.test(ref) || ref.includes('[') || ref.includes('\\') ||
        [...ref].some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127) ||
        ref.split('/').some((seg) => !seg || seg.startsWith('.') || seg.endsWith('.lock'));
    must(!invalid, `Invalid Git symbolic ref "${ref}"`);
    return ref;
  },
  gitOid = (s) => (isSha(s) || isH64(s) ? lc(s) : null),
  packedRefOid = (b, ref) => {
    let oid = null;
    for (const raw of utf8(b).split('\n')) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw,
        sep = line.indexOf(' ');
      if (sep < 0) continue;
      const next = gitOid(line.slice(0, sep)),
        name = line.slice(sep + 1);
      if (next && name === ref) {
        must(!oid || oid === next, `Conflicting packed Git ref "${ref}"`);
        oid = next;
      }
    }
    return oid;
  },
  checkoutStamp = (rt) => {
    const gitFile = (rel) => (lOpt(safeWt(rt, rel, '.git')) ? rdFile(rt, rel, '.git') : null),
      head = rdFile(rt, '.git/HEAD', '.git'),
      packed = gitFile('.git/packed-refs'),
      chain = [],
      seen = new Set(),
      cycle = (ref) => fail(`Cyclic Git symbolic ref "${ref}"`);
    let ref = 'HEAD',
      file = head,
      oid = null;
    for (;;) {
      if (seen.has(ref)) cycle(ref);
      seen.add(ref);
      if (!file) {
        oid = packed ? packedRefOid(packed.bytes, ref) : null;
        chain.push([ref, null, null]);
        break;
      }
      const text = gitRecord(file.bytes);
      if (text.startsWith('ref:')) {
        const target = gitRef(text.slice(4));
        chain.push([ref, file.sha256, target]);
        if (seen.has(target)) cycle(target);
        ref = target;
        file = gitFile(`.git/${ref}`);
      } else {
        oid = gitOid(text);
        must(oid, `Invalid Git ref "${ref}"`);
        chain.push([ref, file.sha256, null]);
        break;
      }
    }
    return jcs([chain, packed?.sha256 ?? null, oid, rdFile(rt, KPJ).sha256, rdFile(rt, BREL, QD).sha256, rdFile(rt, HREL, 'scripts').sha256]);
  },
  checkoutDrifted = (rt, stamp) => {
    try {
      return checkoutStamp(rt) !== stamp;
    } catch (e) {
      if (eCode(e) !== 'ENOENT') throw e;
      return true;
    }
  },
  chkBun = (b, n, v, ps) => {
    must(b[K_PN] === n && b[K_PV] === v, E_QB);
    must(b[K_PJ] === ps, `Bad ${K_PJ}`);
    must(isH40(b.headOid), 'headOid');
  },
  chkAnc = (ex, rt, g, anc, desc) => {
    const c = unG(rt, g);
    must(isH40(anc) && isSha(desc), 'headOid');
    try {
      runC(ex, c.gitBin, ['merge-base', '--is-ancestor', anc, lc(desc)], rt, c.env);
    } catch {
      fail(`${anc} not an ancestor of ${desc}`);
    }
  },
  wtSt = (rt, env) => {
    const { pkg, sha256: pkgSha } = rdPkg(rt);
    chkNpm(rt, pkg, env);
    const { bundleSha256: bSha, bundle: wtB } = loadBun(rt, BREL);
    chkBun(wtB, pkg.name, pkg.version, pkgSha);
    return { pkg, pkgSha, bSha, wtB };
  },
  vTag = (rtIn, env, expIn, ex = exSync) => {
    const rt = rp(rtIn),
      gc = gitCtx(rt, env),
      git = (...a) => gitTxt(ex, rt, a, gc),
      gd0 = safeWt(rt, '.git'),
      badG = () => fail(`Git worktree boundary mismatch: ${rt}`),
      gd = !isDir(lOpt(gd0)) || lOpt(pj(gd0, 'commondir')) ? badG() : rp(gd0);
    for (const f of sp('--show-toplevel --git-dir --git-common-dir')) {
      const o = git('rev-parse', f);
      if (!o || rp(pres(rt, o)) !== (f === '--show-toplevel' ? rt : gd)) badG();
    }
    const { pkg, pkgSha, bSha, wtB } = wtSt(rt, env),
      repo = ghSlug(pkg, env),
      tag = `v${pkg.version}`,
      rTag = rTagOf(tag),
      rOn = env?.[K_RT] === 'tag',
      inT = trimS(env?.[K_IT]),
      eTag = isDef(expIn) ? trimS(str(expIn)) : undefined,
      RT = 'Release tag';
    for (const [on, t, l] of [
      [isDef(eTag), eTag, K_ET],
      [rOn, trimS(env?.[K_RN]), RT],
      [!!inT, inT, RT],
    ])
      if (on) must(TAG_RE.test(t) && t === tag, `${l}!=${tag}`);
    must(isDef(eTag) || rOn || inT, `Missing ${tag}`);
    runC(ex, gc.gitBin, sp(`show-ref --verify --quiet ${rTag}`), rt, gc.env);
    const pl = lc(
        git(
          'rev-parse',
          `${rTag}\
^{commit}`,
        ),
      ),
      hc = hdSha(ex, rt, gc);
    must(isSha(pl) && pl === hc, `Tag ${tag}!=HEAD`);
    for (const [k, exp, sk] of [
      [KC, hc, 0],
      [KS, hc, 1],
      [KB, pl, 0],
    ])
      if (isDef(env?.[k]) && (!sk || env[k] !== '')) must(exp === reqSha(env[k], k), `Commit!=${k}`);
    for (const [rel, sh] of [
      [KPJ, pkgSha],
      [BREL, bSha],
    ])
      must(gitShowSha256(ex, rt, ['show', `${rTag}:${rel}`], gc) === sh, `${rel}!=${tag}`);
    chkAnc(ex, rt, gc, wtB.headOid, hc);
    const urls = [git(...sp('remote get-url origin')), ...lines(git(...sp('remote get-url --all origin')))].filter(Boolean);
    must(urls.length >= 2 && urls.every((u) => lc(origSl(u)) === lc(repo)), 'Origin remote URL');
    const ls = lines(git(...sp(`ls-remote --exit-code origin ${rTag} ${rTag}^{}`))),
      rem = lc((ls.find((l) => l.endsWith(`${rTag}^{}`)) ?? ls[0] ?? '').split(/\s+/)[0] ?? '');
    must(isSha(rem) && rem === pl, `Origin ${tag}!=${pl}`);
    return fromEnt(R_KEYS.map((k, i) => [k, [pkg.name, pkg.version, repo, tag, hc, bSha, pkgSha][i]]));
  },
  verifyReleaseTagAndCommit = (o) => vTag(o[K_RR], o.env, o[K_ET], o[K_EX]),
  stgArgs = (o) => {
    const sd = o[K_SD] ?? dn(o[K_TP]),
      fn = o[K_FN] ?? bn(o[K_TP]);
    return { [K_SD]: sd, [K_FN]: fn, [K_CF]: o[K_CF] ?? shaNm(fn) };
  },
  chkOpts = (o, t) => {
    for (const k of [K_PN, K_PV, K_GR]) if (isDef(o[k])) must(o[k] === t[k], `Explicit ${k}`);
    if (isDef(o[QUALIFICATION_BUNDLE_SHA_KEY])) must(o[QUALIFICATION_BUNDLE_SHA_KEY] === t[QUALIFICATION_BUNDLE_SHA_KEY], E_QB);
  },
  revTag = (rt, env, t0, ex, bSha) => {
    const c = vTag(rt, env, t0[K_ET], ex);
    must(sameId(c, t0) && (!bSha || c[QUALIFICATION_BUNDLE_SHA_KEY] === bSha), 'Release tag drifted');
    return c;
  },
  tarMan = (b) => pTar(b).manifest,
  readPublicationStageArtifactsSync = (sd, fn, csF) =>
    withPinnedStageDir(sd, (pin) => {
      const stats = new Map(),
        manifest = stageFileStat(MF, true);
      if (manifest) stats.set(MF, manifest);
      for (const n of [fn, csF, BF]) {
        stats.set(n, stageFileStat(n));
        pin();
      }
      const files = [
        [fn, DL_T],
        [csF, DL_C],
        [BF, DL_B],
      ];
      chkStageSizes((n) => stats.get(n), { [K_CF]: csF, [K_FN]: fn }, true);
      return readPinnedFiles(pres(sd), stats, files, pin, manifest?.sz ?? 0).map(([, bytes]) => wSha(bytes));
    }),
  verifyStageArtifactsSync = (o) => {
    const { [K_SD]: sd, [K_FN]: fn, [K_CF]: csF, [K_DG]: dg, [QUALIFICATION_BUNDLE_SHA_KEY]: bSha, env, [HEAD_COMMIT_KEY]: hc } = o,
      ex = exOf(o),
      rt = rp(o[K_RR]),
      gc = gitCtx(rt, env),
      { pkg: wP, pkgSha, bSha: wBSha, wtB } = (chkBDir(sd, rt), wtSt(rt, env)),
      pN = o[K_PN] ?? wP.name,
      pV = o[K_PV] ?? wP.version;
    if (o.checkOpts) chkOpts(o, { ...o, [K_PN]: wP.name, [K_PV]: wP.version });
    must(hasTxt(pN) && isSem(pV) && chkTgz(fn) && csF === shaNm(fn), 'Bad stage');
    const [{ bytes: tgz }, { bytes: csB, sha256: cS }, { bytes: bB, sha256: bS }] = readPublicationStageArtifactsSync(sd, fn, csF),
      act = artDig(tgz);
    must(eqDig(act, dg) && utf8(csB) === csLine(dg.sha256, fn), 'Digest');
    must(bS === wBSha && (!isDef(bSha) || (isH64(bSha) && bS === lc(bSha))), 'Staged qualification bundle digest mismatch');
    const sb = pUtf8(bB, BF);
    chkBun(sb, pN, pV, pkgSha);
    must(verBun(sb, { requireProductionAttestation: true }).valid && sb.packageTarballSha256 === dg.sha256, E_QB);
    must(sb.headOid === wtB.headOid, 'headOid');
    chkAnc(ex, rt, gc, wtB.headOid, hc ? reqSha(hc, HEAD_COMMIT_KEY) : hdSha(ex, rt, gc));
    const tP = tarMan(tgz);
    chkPub(tP);
    must(tP.name === pN && tP.version === pV && !tP.private && !wP.private && sp('publishConfig repository bin').every((k) => jcs(tP[k] ?? null) === jcs(wP[k] ?? null)), 'Tarball package/package.json mismatch');
    return { raw: [tgz, csB, bB], shas: [act.sha256, cS, bS] };
  },
  verifyStagedCheckoutSync = (o, headError = `${HEAD_COMMIT_KEY}!=HEAD`) => {
    const rt = o[K_RR],
      stamp = checkoutStamp(rt),
      v = verifyStageArtifactsSync(o),
      artifactDrift = checkoutDrifted(rt, stamp);
    must(o[HEAD_COMMIT_KEY] === hdSha(exOf(o), rt, gitCtx(rt, o.env)), headError);
    must(!checkoutDrifted(rt, stamp) && !artifactDrift, 'Drifted');
    return { ...v, stamp };
  },
  tmpParOf = (o) => o.snapshotParentDir ?? (hasTxt(o.env?.TMPDIR) ? o.env.TMPDIR : undefined),
  withSnap = (o, cb) => {
    const rt = rp(o[K_RR]),
      sa = stgArgs(o),
      {
        shas: [tS, cS, bS],
      } = o._preverified ?? verifyStageArtifactsSync({ ...o, ...sa, [K_RR]: rt, checkOpts: 1 }),
      pR = tmpPar(rt, tmpParOf(o)),
      ch0 = jStr(chkChain(pR)),
      pins = [];
    let sn = null,
      sFd = null,
      sSt = null,
      as = false,
      e0 = null;
    const bd = () => badDir(sn),
      clean = () => {
        while (pins.length) cl0(pins.pop()[1]);
        if (sFd !== null) {
          if (!WIN && sSt && sameD(fSt(sFd), sSt))
            tryQ(() => {
              fchS(sFd, 448);
              fsyFd(sFd);
            });
          cl0(sFd);
        }
        if (sn)
          try {
            cleanStage(sn);
          } catch (ce) {
            if (!e0) throw ce;
          }
      },
      chkP = () => {
        if (jStr(chkChain(pR)) !== ch0) badPar(sn ?? pR);
        const sF = fSt(sFd);
        if ([lOpt(sn), sF].some((s) => !sameD(s, sSt) || badM(s, 320)) || badU(sF)) bd();
        for (const [p, fd, st, sha] of pins) {
          const f = fSt(fd),
            sz = st.sz,
            b = Buffer.allocUnsafe(sz + 1);
          if (!optF(p, st) || !sameF(f, st) || f.nl !== 1 || badU(f) || badM(f, 292) || rdS(fd, b, 0, sz + 1, 0) !== sz || sha256(b.subarray(0, sz)) !== sha) bd();
        }
      };
    try {
      sn = mkSib(pR, `${MP}rel-`, rt, pinD(pR));
      const [uR, gR] = [
        [
          'user.npmrc',
          `registry=${REG}/
@msn-control:registry=${REG}/
`,
        ],
        ['global.npmrc', '#\n'],
      ].map(([n, c]) => wrStage(sn, n, c));
      inStg(sn, ({ dSt }) => {
        sFd = opS('.', DIR_F);
        sSt = fSt(sFd);
        if (!sameD(sSt, dSt)) bd();
        for (const r of [uR, gR]) {
          const l = bn(r.path);
          pins.push([r.path, opS(l, O_RDONLY | NOF), lSt(l), r.sha256]);
        }
        if (!WIN) {
          fchS(sFd, 320);
          fsyFd(sFd);
          sSt = fSt(sFd);
        }
      });
      chkP();
      const res = cb({
        [K_SN]: sn,
        [K_UN]: uR.path,
        [K_GN]: gR.path,
        [K_GC]: WIN ? sn : null,
        tarballSha256: tS,
        checksumSha256: cS,
        bundleSha256: bS,
        [K_DG]: o[K_DG],
      });
      if (typeof res?.then === 'function') {
        as = true;
        return res
          .then(
            (v) => (chkP(), v),
            (e) => {
              e0 = e;
              throw e;
            },
          )
          .finally(clean);
      }
      chkP();
      return res;
    } catch (e) {
      e0 = e;
      throw e;
    } finally {
      if (!as) clean();
    }
  },
  deadP = (p) => {
    if (!posI(p)) return false;
    try {
      pKill(p, 0);
      return false;
    } catch (e) {
      return eCode(e) === 'ESRCH';
    }
  },
  deadAf = (s, p) => s.startsWith(p) && deadP(num(s.slice(p.length).split('-')[0])),
  jLn = (o) => `${jStr(o)}
`,
  pLn = () => jLn({ pid: PID, createdAt: now() }),
  mkSib = (pR, pfx, wt, expP) => {
    chkChain(pR);
    chkBound(pR, wt);
    const pSt = pinD(pR, expP),
      d = mktS(pj(pR, pfx));
    if (!WIN) {
      const [fd] = opDFd(d, () => badDir(d));
      try {
        fchS(fd, 448);
      } finally {
        cl0(fd);
      }
    }
    return bindDir(d, wt, pSt);
  },
  jNm = (l) => `${l}.replace-journal.json`,
  rmJrn = (jL, pFd) => {
    try {
      ulS(jL);
    } catch (e) {
      if (eCode(e) !== 'ENOENT') throw e;
    }
    if (!WIN) fsyS(pFd);
  },
  rmBnd = (d) => {
    if (d && getBind(pres(d))[1]) cleanStage(d);
  },
  isSet = (ns, m) => {
    const e = new Set([m[K_FN], m[K_CF], BF, MF]);
    return ns.length === 4 && ns.every((n) => e.has(n));
  },
  assertStageEmptyOrAbsentSync = (x, l, ep, existing) => {
    const s0 = lOpt(l);
    if (!s0) return null;
    chkPrv(s0, ep);
    const s = x.inD(
      l,
      (_f, st) => {
        const entries = lsS('.');
        if (entries.length) {
          must(existing && entries.includes(MF), `Stage dir "${ep}" must be absent or empty`);
          existing();
        }
        return st;
      },
      () => badDir(ep),
    );
    x.mS(lOpt(l), s);
    return s;
  },
  prepareStageTargetSync = (dIn, wt) => {
    const rF = chkBound(dIn, wt),
      pR = dn(rF),
      fL = chkB(bn(rF)),
      jL = jNm(fL);
    const had = lsS(pR).some((e) => e === jL || e.startsWith(`${jL}.tmp-`));
    if (had) recoverStageJournalSync(rF, wt);
    const pSt = pinD(pR);
    let recovered = false;
    const fSt0 = inPar(pR, pSt.dev, pSt.ino, rF, (x) => assertStageEmptyOrAbsentSync(x, fL, rF, () => { recovered = true; }));
    if (recovered) {
      bindDir(rF, wt, pSt);
      must(sameD(lOpt(rF), fSt0), `Stage dir "${rF}" identity changed`);
    }
    return { rF, fL, pR, pSt, fSt0, recovered };
  },
  okRec = (n) => n === KOWN || n === KSTL || n.startsWith(`${KOWN}.tmp-`),
  isDeadLk = (l, ep, s) =>
    okF(s) &&
    s.sz > 0 &&
    s.sz < 4096 &&
    !!tryQ(() => {
      const r = pUtf8(rdPin(l, ep, s), ep);
      return isObj(r) && deadP(r.pid);
    }),
  lockStage = (sd, wt, hk) => {
    const r = chkBound(sd, wt),
      pD = dn(r),
      lL = `${chkB(bn(r))}.lock`,
      lp = pj(pD, lL),
      rL = `${lL}.reclaim`,
      rD = pj(pD, rL),
      cnt = () => fail(`Concurrent release staging lock is already held at "${lp}"`),
      p0 = pinD(pD),
      withP = (fn) => inPar(pD, p0.dev, p0.ino, r, fn);
    return withP((x) => {
      const rmR = (l, exp) => {
          x.inD(l, (_f, st) => {
            x.mS(st, exp);
            for (const n of lsS('.')) {
              const s = lOpt(chkB(n));
              if (okF(s) && okRec(n)) rmPin(n, s, r, x.cD, st);
            }
          });
          x.mS(lOpt(l), exp);
          rmdS(l);
          fsyCleanup(x.pFd);
        },
        recS = () => {
          x.cD(x.pSt);
          const rP = lOpt(rL);
          if (!rP) return 1;
          if (!isDir(rP) || badU(rP) || (!WIN && (rP.m & 63) !== 0)) return 0;
          let rSt = null;
          const ok = x.inD(
            rL,
            (_f, st) => {
              rSt = st;
              if (
                !sameD(st, rP) ||
                !lsS('.').every((n) => {
                  const s = lOpt(chkB(n));
                  return okRec(n) && (!s || okF(s));
                })
              )
                return 0;
              const oP = lOpt(KOWN);
              return !oP ? now() - st.ms >= REC_MS && !lOpt(KOWN) : isDeadLk(KOWN, rD, oP);
            },
            cnt,
          );
          if (!ok || !optD(rL, rSt)) return 0;
          const dead = `${rL}.dead-${PID}-${rHex()}`;
          try {
            rnS(rL, dead);
          } catch {
            return !lOpt(rL);
          }
          rmR(dead, rSt);
          return 1;
        };
      for (const n of lsS('.')) {
        const s = (deadAf(n, `${lL}.tmp-`) || deadAf(n, `${rL}.dead-`)) && lOpt(chkB(n));
        if (s && !badU(s)) {
          if (isFile(s)) rmQ(n);
          else if (isDir(s)) tryQ(() => rmR(n, s));
        }
      }
      for (let a = 0; a < 2; a++) {
        let held;
        try {
          try {
            wrAtom(lL, pLn(), 384, { afterLink: (st) => (held = st) });
            fsyFd(x.pFd);
          } catch (e) {
            if (held) {
              tryQ(() => {
                x.cD(x.pSt);
                if (optF(lL, held)) { ulS(lL); fsyFd(x.pFd); }
              });
            }
            throw e;
          }
          return () =>
            tryQ(() =>
              withP(() => {
                if (optF(lL, held)) rmQ(lL);
              }),
            );
        } catch (e) {
          if (held || eCode(e) !== E_EX) throw e;
          if (a > 0) cnt();
          for (let q = 0; ; q++) {
            try {
              mkdS(rL, { mode: 448 });
              break;
            } catch (me) {
              if (q || eCode(me) !== E_EX || !recS()) cnt();
            }
          }
          let rSt = null;
          try {
            rSt = x.inD(
              rL,
              (rFd, st) => {
                if (!WIN) fchS(rFd, 448);
                wrAtom(KOWN, pLn(), 384);
                fsyFd(rFd);
                return st;
              },
              cnt,
            );
            const pre = lOpt(lL),
              obs = hk?.onStaleLockObserved;
            if (!pre) continue;
            if (!isDeadLk(lL, lp, pre)) cnt();
            if (obs) {
              cd(x.cwd0);
              try {
                obs({ lockPath: lp, reclaimDir: rD });
              } finally {
                cd(pD);
                x.cD(x.pSt);
              }
            }
            const cur = lOpt(lL);
            if (!sameF(cur, pre) || !optD(rL, rSt) || !isDeadLk(lL, lp, cur)) cnt();
            try {
              rnS(lL, pj(rL, KSTL));
            } catch {
              cnt();
            }
            fsyFd(x.pFd);
          } finally {
            if (rSt && optD(rL, rSt)) tryQ(() => rmR(rL, rSt));
          }
        }
      }
      cnt();
    });
  },
  pMan = (raw, info) => {
    const bad = (s = '') => fail(`Bad manifest${s}`);
    if (raw.includes('"__proto__"')) bad();
    const p = pJson(raw, MF),
      d = p?.[K_DG];
    if (!isObj(p) || !isObj(d)) bad();
    const ks = oKeys(p);
    for (const k of ks) if (!ALLOWED_KEYS.has(k)) bad(`: unexpected key "${k}"`);
    if (
      ks.length !== ALLOWED_KEYS.size ||
      p.schemaVersion !== 1 ||
      !hasTxt(p[K_PN]) ||
      !isSem(p[K_PV]) ||
      chkSl(p[K_GR], MF) !== p[K_GR] ||
      p[K_ET] !== `v${p[K_PV]}` ||
      !isSha(p[HEAD_COMMIT_KEY]) ||
      !reOk(p[K_FN], TGZ_RE) ||
      p[K_CF] !== shaNm(p[K_FN]) ||
      oKeys(d).length !== 3 ||
      !isH64(d.sha256) ||
      !isSha(d.sha1) ||
      !reOk(d.integrity, /^sha512-/) ||
      !isH64(p[QUALIFICATION_BUNDLE_SHA_KEY]) ||
      (info && M_KEYS.some((k) => p[k] !== info[k]))
    )
      bad();
    return { ...p, [K_DG]: { ...d } };
  },
  chkStageContents = (ep, expected) => {
    const rd = (n, cap) => rdPin(n, ep, undefined, cap), mb = rd(MF, DL_M), m = pMan(utf8(mb)), es = lsS('.');
    must(sha256(mb) === expected && isSet(es, m) && es.every((n) => okF(lOpt(n))));
    chkStageSizes(lSt, m);
    must(eqDig(artDig(rd(m[K_FN], DL_T)), m[K_DG]) && utf8(rd(m[K_CF], DL_C)) === csLine(m[K_DG].sha256, m[K_FN]) && sha256(rd(BF, DL_B)) === m[QUALIFICATION_BUNDLE_SHA_KEY], 'Digest');
  },
  recoverStageReplacementJournalSync = (pR, fL, rF, wt, x, exL) => {
    const jL = jNm(fL);
    x.cD(x.pSt);
    for (const n of lsS('.'))
      if (n.startsWith(`${jL}.tmp-`)) {
        const s = lOpt(chkB(n));
        if (okF(s)) {
          rmPin(n, s, rF, x.cD, x.pSt);
          fsyCleanup(x.pFd);
        }
      }
    const j0 = lOpt(jL),
      badJ = () => fail(`Bad journal "${jL}"`);
    if (!j0) return null;
    if (!okF(j0) || (!WIN && (j0.m & 63) !== 0) || j0.sz <= 0 || j0.sz > 4096) badJ();
    const j = pUtf8(rdPin(jL, rF, j0), jL),
      [pD0, pI0, oD, oI, nD, nI, fL0, bk, nx, expM] = J_KEYS.slice(1).map((k) => j?.[k]),
      absent = oD === null && oI === null;
    if (
      !isObj(j) ||
      oKeys(j).length !== J_KEYS.length ||
      !J_KEYS.every((k) => hasOwn(j, k)) ||
      j.version !== 1 ||
      !J_IDS.every((k) => absent && (k === 'oldDirDev' || k === 'oldDirIno') ? j[k] === null : reOk(j[k], ID_RE)) ||
      (oD === nD && oI === nI) ||
      fL0 !== fL ||
      (absent ? bk !== null : !isStr(bk) || !tryQ(() => chkB(bk)) || !bk.startsWith(PF_P) || bk === fL) ||
      ![PF_B, PF_D].some((p) => chkB(nx).startsWith(p)) ||
      [fL, exL].includes(nx) ||
      !isH64(expM)
    )
      badJ();
    x.cD(x.pSt);
    reqIno(fSt(x.pFd), pD0, pI0);
    const pinL = (l, d, i) => {
        const r = lOpt(l);
        return dIno(r, d, i) ? pinD(l, chkPrv(r, pj(pR, l))) : badJrn();
      },
      chkNx = (l, st) =>
        x.inD(
          l,
          (_f, s) => {
            try {
              must(sameD(s, st));
              chkStageContents(pj(pR, l), expM);
            } catch {
              badJrn();
            }
          },
          badJrn,
        ),
      done = (d, i, nw, bS) => {
        const s = pinL(fL, d, i);
        fsyFd(x.pFd);
        if (nw) {
          if (bS) x.rmE(bk, bS, x.pFd);
          setBind(rF, pR, x.pSt, fL, s, wt);
        }
        rmJrn(jL, x.pFd);
        return s;
      },
      fR = lOpt(fL),
      bR = bk ? lOpt(bk) : null,
      nR = lOpt(nx),
      chkSw = () => {
        if (lOpt(fL)) badJrn();
        if (!absent) reqIno(lOpt(bk), oD, oI);
      },
      installNext = (bS) => {
        chkSw();
        reqIno(lOpt(nx), nD, nI);
        rnS(nx, fL);
        BINDS.delete(pj(pR, nx));
        return done(nD, nI, 1, bS);
      };
    if (!bR && dIno(fR, oD, oI)) {
      pinL(fL, oD, oI);
      if (nR) {
        const np = pj(pR, nx);
        const st = pinL(nx, nD, nI);
        chkNx(nx, st);
        setBind(np, pR, x.pSt, nx, st, wt);
        fsyFd(x.pFd);
        rmJrn(jL, x.pFd);
        cleanStage(np);
        x.cD(x.pSt);
      }
      return done(oD, oI);
    }
    if (!fR) {
      if (absent) {
        if (!nR) badJrn();
        chkNx(nx, pinL(nx, nD, nI));
        return installNext();
      }
      if (!bR) badJrn();
      const bS = pinL(bk, oD, oI);
      if (nR) {
        chkNx(nx, pinL(nx, nD, nI));
        x.inD(
          bk,
          (_f, s) => {
            if (!sameD(s, bS) || lsS('.').length) badJrn();
          },
          badJrn,
        );
        return installNext(bS);
      }
      chkSw();
      rnS(bk, fL);
      return done(oD, oI);
    }
    if (!nR && dIno(fR, nD, nI)) {
      const f0 = pinL(fL, nD, nI),
        bS = bR ? pinL(bk, oD, oI) : null;
      chkNx(fL, f0);
      return done(nD, nI, 1, bS);
    }
    badJrn();
  },
  recoverStageJournalSync = (sd, wt) => {
    const wR = resRt(wt),
      rF = chkBound(sd, wR),
      pR = dn(rF),
      un = lockStage(rF, wR);
    try {
      const pSt = pinD(pR);
      return inPar(pR, pSt.dev, pSt.ino, rF, (x) => recoverStageReplacementJournalSync(pR, chkB(bn(rF)), rF, wR, x));
    } finally {
      un();
    }
  },
  commitStageSync = (tDir, loc, wt, preC, hk) => {
    const rT = pres(tDir),
      { rF, fL, pR } = loc,
      bd = () => badDir(rF),
      tL = chkB(bn(rT)),
      [tk, tb] = getBind(rT),
      unT = () => unBind(tk, rT);
    if (!tb || !wt || tb.p !== pR || dn(rF) !== pR || tb.l !== tL) bd();
    reqIno(pinD(pR, loc.pSt), tb.pd, tb.pi, () => badPar(rF));
    const mR = rdFile(rT, MF, undefined, DL_M),
      m = pMan(utf8(mR.bytes));
    const un = lockStage(rF, wt);
    try {
      chkBound(rF, wt);
      preC?.();
      inPar(pR, tb.pd, tb.pi, rF, (x) => {
        const recSt = recoverStageReplacementJournalSync(pR, fL, rF, tb.w, x, tL),
          { pFd, pSt, cD, mS } = x,
          chkT = (contents = false) => {
            cD(pSt);
            reqIno(chkPrv(lOpt(tL), rT), tb.dd, tb.di, bd);
            x.inD(tL, () => contents ? chkStageContents(rT, mR.sha256) : chkStageSizes(lSt, m), bd);
          },
          f0 = (chkT(), assertStageEmptyOrAbsentSync(x, fL, rF));
        if (f0) mS(f0, loc.fSt0 ?? recSt ?? bd());
        const bk = f0 ? `${PF_P}${PID}-${rHex()}` : null,
          jL = jNm(fL),
          ev = { finalDir: rF, backupLeaf: bk, journalLeaf: jL, nextLeaf: tL };
        let journalPublished = false;
        try {
          wrAtom(jL, jLn(fromEnt(J_KEYS.map((k, i) => [k, [1, pSt.dev, pSt.ino, f0?.dev ?? null, f0?.ino ?? null, tb.dd, tb.di, fL, bk, tL, mR.sha256][i]]))), 384, {
            keepTmp: !!hk?.skipRollback,
            afterTmp: (t) => hk?.onAfterJournalTmpWrite?.({ ...ev, tmpJournalLeaf: t }),
            afterLink: () => (journalPublished = true),
          });
          fsyJrn(pFd, jL);
        } catch (e) {
          // A published journal owns the stage even if temporary cleanup or flushing fails.
          if (journalPublished) unT();
          throw e;
        }
        if (f0) {
          let st = 0,
            jLv = 1;
          try {
            hk?.onBeforeStageBackupRename?.(ev);
            chkT();
            mS(assertStageEmptyOrAbsentSync(x, fL, rF), f0);
            rnS(fL, bk);
            st = 1;
            hk?.onAfterStageBackupRename?.(ev);
            chkT(true);
            if (lOpt(fL) || !dIno(lOpt(bk), f0.dev, f0.ino)) badJrn();
            fsyDir(rT);
            rnS(tL, fL);
            st = 2;
            unT();
            fsyFd(pFd);
            hk?.onAfterStageCommitRename?.(ev);
            x.rmE(bk, f0, pFd);
            rmJrn(jL, pFd);
            jLv = 0;
          } catch (er) {
            try {
              if (!hk?.skipRollback) {
                const rollback = tryQ(() => {
                  cD(pSt);
                  if (st === 0 && !lOpt(bk)) return 1;
                  if (st === 1 && !lOpt(fL) && dIno(lOpt(bk), f0.dev, f0.ino)) {
                    rnS(bk, fL);
                    mS(lOpt(fL), f0);
                    fsyFd(pFd);
                    return 1;
                  }
                  return 0;
                });
                if (rollback) {
                  rmJrn(jL, pFd);
                  jLv = 0;
                }
              }
            } finally {
              if (jLv) unT();
            }
            throw er;
          }
        } else {
          try {
            chkT(true);
            if (lOpt(fL)) bd();
            fsyDir(rT);
            rnS(tL, fL);
          } catch (e) {
            // The journal still needs the staged directory if the rename did not commit.
            unT();
            throw e;
          }
          unT();
          fsyFd(pFd);
          hk?.onAfterStageCommitRename?.(ev);
          rmJrn(jL, pFd);
        }
        reqIno(prvD(fL, rF), tb.dd, tb.di, bd);
        unT();
      });
      fsyDir(pR);
      return bindDir(rF, wt, loc.pSt);
    } finally {
      un();
    }
  },
  packReleaseStage = async ({ [K_RR]: rtIn, [K_PV]: pv, [K_SD]: sIn, env, [K_EX]: ex, hooks: hk }) => {
    const rt = rp(rtIn),
      loc = prepareStageTargetSync((sIn ?? env?.[K_RSD]) || pj(rp(tmpdir()), `ms-rel-${rHex(8)}`), rt),
      chkT = () => vTag(rt, env, `v${pv}`, ex),
      pre = chkT();
    if (loc.recovered) {
      const m = readStageManifestSync(loc.rF, pre, rt);
      verifyStagedCheckoutSync({ ...m, [K_RR]: rt, [K_SD]: loc.rF, env, [K_EX]: ex, checkOpts: 1 });
      return {
        [K_SD]: loc.rF,
        [K_FN]: m[K_FN],
        [K_CF]: m[K_CF],
        [K_TP]: pj(loc.rF, m[K_FN]),
        checksumPath: pj(loc.rF, m[K_CF]),
        qualificationBundlePath: pj(loc.rF, BF),
        [K_DG]: m[K_DG],
      };
    }
    let tmp = null,
      pT = null;
    try {
      tmp = mkSib(loc.pR, `${PF_B}${PID}-`, rt, loc.pSt);
      pT = mkTmpStg(rt);
      const npm = trustedReleaseTool(rt, env, 'npm'),
        rawP = str(runC(ex ?? exSync, npm.bin, [...npm.args, ...sp('pack --json --ignore-scripts --pack-destination'), pT], rt, releaseToolEnv(env, 'npm', npm.safePath))),
        post = chkT(),
        pr = (must(sameId(post, pre), 'Drifted'), pJson(rawP, 'pack')),
        fn = chkTgz((isArr(pr) ? pr[0] : pr)?.[K_FN], K_FN),
        { bytes: tgz } = rdFile(pT, fn, undefined, DL_T),
        dg = artDig(tgz),
        csF = shaNm(fn),
        { [K_PJ]: _p, ...mId } = post,
        files = [
          [fn, tgz],
          [csF, csLine(dg.sha256, fn)],
          [BF, rdFile(rt, BREL, QD, DL_B).bytes],
          [MF, jLn({ schemaVersion: 1, ...mId, [K_FN]: fn, [K_CF]: csF, [K_DG]: dg })],
        ],
        sizes = new Map(files.map(([n, c]) => [n, { sz: isBuf(c) ? c.byteLength : Buffer.byteLength(c, 'utf8') }]));
      chkStageSizes((n) => sizes.get(n), { [K_CF]: csF, [K_FN]: fn });
      for (const [n, c] of files) wrStage(tmp, n, c);
      const { shas, stamp } = verifyStagedCheckoutSync({
        ...post,
        [K_RR]: rt,
        [K_SD]: tmp,
        [K_FN]: fn,
        [K_CF]: csF,
        [K_DG]: dg,
        env,
        [K_EX]: ex,
      });
      must(shas[2] === post[QUALIFICATION_BUNDLE_SHA_KEY], 'Drifted');
      const sd = commitStageSync(tmp, loc, rt, () => must(!checkoutDrifted(rt, stamp), 'Drifted'), hk),
        at = (n) => pj(sd, n);
      tmp = null;
      return {
        [K_SD]: sd,
        [K_FN]: fn,
        [K_CF]: csF,
        [K_TP]: at(fn),
        checksumPath: at(csF),
        qualificationBundlePath: at(BF),
        [K_DG]: dg,
      };
    } finally {
      try {
        if (pT) cleanStage(pT);
      } finally {
        rmBnd(tmp);
      }
    }
  },
  resRt = (wt, env) => rp(wt ?? env?.[K_RWR]?.trim() ?? DEF_ROOT),
  prepPub = (o, eTag) => {
    const rt = rp(o[K_RR]),
      t0 = vTag(rt, o.env, eTag, o[K_EX]),
      sa = (chkOpts(o, t0), stgArgs(o)),
      sCtx = { ...o, ...t0, ...sa, [K_RR]: rt, checkOpts: 1 };
    [tmpParOf(sCtx), ...[o.env?.TMP, o.env?.TEMP].filter(hasTxt)].forEach((p) => tmpPar(rt, p));
    return { rt, t0, sa, sCtx, v: verifyStageArtifactsSync(sCtx) };
  },
  SRV = `const{parentPort:p,workerData:w}=require('worker_threads'),b=Buffer.from(w.b);require('http').createServer((q,r)=>{const k=q.method==='GET'&&q.url===w.r;r.writeHead(k?200:404,{...(k?{'Content-Type':'${OCT}','Content-Length':b.length}:{}),Connection:'close'}).end(k?\
b:void 0)}).listen(0,'127.0.0.1',function(){p.postMessage(this.address().port)});`,
  withSrv = async (buf, fnm, fn) => {
    const r = `/${rHex(24)}/${chkTgz(fnm)}`,
      w = new Worker(SRV, { eval: true, workerData: { b: Uint8Array.from(buf), r } });
    let wE = null;
    try {
      const port = await new Promise((res, rej) => {
        w.once('message', (m) => (posI(m) ? res(m) : rej(Error('port'))));
        w.once('error', rej);
        w.once('exit', (c) => rej(Error(`Exit ${c}`)));
      });
      w.on('error', (e) => {
        wE ??= e;
      });
      const out = await fn(`http://127.0.0.1:${port}${r}`);
      if (wE) throw wE;
      return out;
    } finally {
      await w.terminate();
    }
  },
  withPub = (sCtx, fn) =>
    !WIN
      ? (chkChain('/dev'), must(lSt(DEV_N).ch && !lOpt(DEV_G) && !lOpt(DEV_H), 'Bad /dev'), fn({ cwd: '/dev', uCfg: DEV_N, gCfg: DEV_G, ghCfg: DEV_H }))
      : withSnap(sCtx, (s) => fn({ cwd: s[K_SN], uCfg: DEV_N, gCfg: s[K_GN], ghCfg: s[K_GC] })),
  stagePublishNpmPackage = async (o) => {
    const { [K_PV]: pv, env, [K_DG]: dg, fetchImpl } = o,
      ex = exOf(o),
      { rt, t0, sa, sCtx, v } = prepPub(o, isDef(pv) ? `v${pv}` : undefined),
      tgz = toBuf(v.raw[0]),
      url = `${REG}/${[t0[K_PN], t0[K_PV]].map(enc).join('/')}`,
      res = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      }),
      [KU, KG] = sp('userconfig globalconfig');
    if (res.status === 404) {
      await withPub({ ...sCtx, _preverified: v }, async (pub) => {
        revTag(rt, env, t0, ex, v.shas[2]);
        const npm = trustedReleaseTool(rt, env, 'npm'),
          pE = releaseToolEnv(env, 'publish', npm.safePath);
        pE.NO_PROXY = pE.no_proxy = [pE.NO_PROXY, pE.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
        ['registry', KU, KG].forEach((k, i) => {
          pE[`npm_config_${k}`] = pE[`NPM_CONFIG_${k.toUpperCase()}`] = [REG, pub.uCfg, pub.gCfg][i];
        });
        await withSrv(tgz, sa[K_FN], async (u) =>
          runC(ex, npm.bin, [...npm.args, ...sp(`stage publish ${u} --provenance --access public --registry ${REG} --@msn-control:registry=${REG} --${KU}`), pub.uCfg, `--${KG}`, pub.gCfg], pub.cwd, pE),
        );
      });
      revTag(rt, env, t0, ex, v.shas[2]);
      verifyStageArtifactsSync(sCtx);
      return { action: 'staged-publish', registryUrl: url };
    }
    must(res.status === 200, `HTTP ${res.status}`);
    const body = await res.text(),
      m = (revTag(rt, env, t0, ex, v.shas[2]), verifyStageArtifactsSync(sCtx), pJson(body, url));
    must((!isDef(m?.name) || m.name === t0[K_PN]) && (!isDef(m?.version) || m.version === t0[K_PV]) && m?.dist?.shasum === dg.sha1 && m?.dist?.integrity === dg.integrity, 'Npm digest');
    return { action: A_VE, registryUrl: url };
  },
  mkGhEnv = (s, d, p) => {
    const env = releaseToolEnv(s, 'gh', p);
    return {
      ...env,
      GH_TOKEN: isStr(s?.GH_TOKEN) ? s.GH_TOKEN : (PENV.GH_TOKEN ?? ''),
      GH_HOST: 'github.com',
      GH_CONFIG_DIR: d,
      GH_PROMPT_DISABLED: '1',
      NO_COLOR: '1',
    };
  },
  prepareDownloadedStageDirSync = (dlDir, sd, wt, env = PENV, hk, ex = exSync) => {
    must(!isDef(wt) || hasTxt(wt), 'Bad root');
    const rt = resRt(wt, env),
      src = chkBound(dlDir, rt);
    must(isDir(lOpt(src)), `Bad "${dlDir}"`);
    const { manifest: m, files: fs0 } = readDownloadedStageFiles(src);
    for (const k of [KC, KB]) if (isDef(env?.[k])) must(m[HEAD_COMMIT_KEY] === reqSha(env[k], k), `${HEAD_COMMIT_KEY}!=${k}`);
    must(m[HEAD_COMMIT_KEY] === hdSha(ex, rt, gitCtx(rt, env)), `${HEAD_COMMIT_KEY}!=HEAD`);
    const loc = prepareStageTargetSync(sd, rt);
    if (loc.recovered) {
      const recoveredManifest = readStageManifestSync(loc.rF, m, rt);
      must(jcs(recoveredManifest) === jcs(m), 'Recovered release stage mismatch');
      verifyStagedCheckoutSync({ ...m, [K_RR]: rt, [K_SD]: loc.rF, env, [K_EX]: ex }, 'Drifted');
      return loc.rF;
    }
    let tmp = mkSib(loc.pR, PF_D, rt, loc.pSt);
    try {
      for (const [n, b] of fs0) wrStage(tmp, n, b);
      const { stamp } = verifyStagedCheckoutSync({ ...m, [K_RR]: rt, [K_SD]: tmp, env, [K_EX]: ex });
      const c = commitStageSync(tmp, loc, rt, () => must(!checkoutDrifted(rt, stamp), 'Drifted'), hk);
      tmp = null;
      return c;
    } finally {
      rmBnd(tmp);
    }
  },
  publishGitHubRelease = (o) => {
    const { [K_ET]: eTag, env } = o,
      ex = exOf(o),
      { rt, t0, sa, sCtx, v } = prepPub(o, eTag),
      tag = t0[K_ET],
      repo = t0[K_GR],
      rp0 = `repos/${repo}`,
      relP = `${rp0}/releases`,
      assets = [sa[K_FN], sa[K_CF], BF].map((n, i) => [n, toBuf(v.raw[i]), v.shas[i]]),
      expN = new Set(assets.map(([n]) => n)),
      badR = () => fail(`Bad ${tag}`),
      badA = (n, d) => fail(`Asset "${n}" mismatch${d ? `: ${d}` : ''}`),
      safeId = (v) => posI(v) && Number.isSafeInteger(v),
      okUp = (a) => !isDef(a.state) || a.state === 'uploaded',
      out = (action) => ({ action, tag });
    return withPub({ ...sCtx, _preverified: v }, ({ cwd, ghCfg }) => {
      const ghTool = trustedReleaseTool(rt, env, 'gh'),
        gE = mkGhEnv(env, ghCfg, ghTool.safePath),
        gh = (a) => str(runC(ex, ghTool.bin, a, cwd, gE)),
        api = (ep, k = tag) => pJson(gh(['api', ep]), k),
        apiPage = (ep, page) => {
          const raw = gh(['api', ep, '--include']).trimStart(),
            boundary = /\r?\n\r?\n/.exec(raw),
            headers = /^HTTP\/\d(?:\.\d)?\s+\d{3}\b/i.test(raw),
            bad = () => fail('Bad GitHub release pagination');
          if (headers && !boundary) bad();
          const ls = pJson(headers ? raw.slice(boundary.index + boundary[0].length) : raw, ep);
          must(isArr(ls), 'Bad');
          if (!headers) return { ls, next: ls.length < 100 ? null : page + 1 };
          const links = [];
          let inLink = false,
            next = null;
          for (const line of raw.slice(0, boundary.index).split(/\r?\n/)) {
            const h = /^link:\s*(.*)$/i.exec(line);
            if (h) {
              links.push(h[1]);
              inLink = true;
            } else if (inLink && /^[ \t]/.test(line)) links[links.length - 1] += ` ${line.trim()}`;
            else inLink = false;
          }
          for (const link of links.join(',').split(',')) {
            const entry = /<([^>]+)>(.*)/.exec(link);
            if (!entry || !/(?:^|;)\s*rel\s*=\s*(?:"next"|next)(?=\s*(?:;|$))/i.test(entry[2])) continue;
            let u;
            try {
              u = new URL(entry[1], 'https://api.github.com');
            } catch {
              bad();
            }
            const value = u.searchParams.get('page'),
              size = u.searchParams.get('per_page');
            if (u.origin !== 'https://api.github.com' || !reOk(value, /^[1-9]\d*$/) || !Number.isSafeInteger(Number(value)) || Number(value) !== page + 1 || (size !== null && size !== '100') || next !== null) bad();
            next = Number(value);
          }
          return { ls, next };
        },
        chkRem = () => {
          let r = api(`${rp0}/git/ref/tags/${tag}`);
          must(isObj(r) && (!isDef(r.ref) || r.ref === rTagOf(tag)), 'ref');
          r = r.object;
          for (let d = 0; d < 4 && r?.type === 'tag'; d++) r = api(`${rp0}/git/tags/${reqSha(r.sha, 'tag')}`, r.sha)?.object;
          must(r?.type === 'commit' && reqSha(r.sha, 'tag') === t0[HEAD_COMMIT_KEY], `GitHub tag ${repo}@${tag}`);
        },
        assertB = () => {
          revTag(rt, env, t0, ex, v.shas[2]);
          chkRem();
        },
        chkR = (r, dr2, eid) => (isObj(r) && safeId(r.id) && (!eid || r.id === eid) && isArr(r.assets) && typeof r.draft === 'boolean' && (!isDef(dr2) || r.draft === dr2) && r.tag_name === tag ? r : badR()),
        byId = (i, d) => chkR(api(`${relP}/${i}`), d, i),
        tagR = () => {
          try {
            return chkR(api(`${relP}/tags/${tag}`), false);
          } catch (e) {
            if (/\b404\b|not found/i.test(`${eMsg(e)} ${e?.stderr ?? ''}`)) return null;
            throw e;
          }
        },
        findR = (dr2) => {
          const hs = [];
          for (let p = 1; p;) {
            const { ls, next } = apiPage(`${relP}?per_page=100${p > 1 ? `&page=${p}` : ''}`, p);
            for (const r of ls) {
              must(isObj(r), 'Bad');
              if (r.tag_name === tag) hs.push(r);
            }
            p = next;
          }
          must(hs.length <= 1, `Conflicting releases for ${tag}`);
          return hs[0] ? chkR(hs[0], dr2) : null;
        },
        assetList = (rel2) => {
          const ids = new Set();
          for (const e of rel2.assets) {
            must(isObj(e) && expN.has(e.name), 'Bad asset');
            if (safeId(e.id)) {
              if (ids.has(e.id)) badA(e.name, `duplicate asset ID ${e.id}`);
              ids.add(e.id);
            }
          }
          return rel2.assets;
        },
        starter = (a, n, b, sh, rel2) => {
          if (!rel2.draft) badA(n, `starter asset ${a.id} is not in a draft release (${repo}@${tag}); refusing automatic deletion; inspect the release and asset before manual recovery`);
          if (a.size !== undefined && a.size !== null && (!Number.isSafeInteger(a.size) || a.size < 0 || a.size > b.byteLength)) badA(n, `untrusted starter asset ${a.id} size; refusing automatic deletion`);
          if (a.digest !== undefined && a.digest !== null && a.digest !== '' && a.digest !== sh && a.digest !== `sha256:${sh}`) badA(n, `untrusted starter asset ${a.id} digest; refusing automatic deletion`);
          return a.id;
        },
        miss = (rel2) => {
          const list = assetList(rel2);
          return assets.flatMap(([n, b, sh]) => {
            const f = list.filter((e) => e.name === n),
              a = f[0];
            if (!a) return [[n, b, sh]];
            if (f.length !== 1 || !safeId(a.id)) badA(n);
            if (a.state === 'starter') return [[n, b, sh, starter(a, n, b, sh, rel2)]];
            if (!okUp(a)) badA(n, `untrusted state ${str(a.state)}`);
            if (isDef(a.size) && a.size !== b.byteLength) badA(n);
            const g = runBuf(ex, ghTool.bin, ['api', `${relP}/assets/${a.id}`, '-H', `Accept: ${OCT}`], cwd, gE, b.byteLength + DL_M);
            return g.byteLength === b.byteLength && sha256(g) === sh ? [] : badA(n);
          });
        };
      chkRem();
      const published = tagR();
      let rel = findR(), cr = 0;
      must(published ? rel?.id === published.id && !rel.draft : !rel || rel.draft, `Conflicting releases for ${tag}`);
      if (!rel) {
        assertB();
        const tt = `MissionSpec ${tag}`;
        gh([...sp(`release create ${tag} --repo ${repo} --draft --verify-tag --title`), tt, '--notes', `${tt} release.`]);
        rel = findR(true) ?? fail('No draft');
        cr = 1;
      }
      const id = rel.id,
        dr = rel.draft,
        m = miss(byId(id, dr));
      assertB();
      for (const [n, b, sh, starterId] of m) {
        assertB();
        const current = byId(id);
        if (starterId) {
          const f = assetList(current).filter((e) => e.name === n),
            a = f[0];
          if (f.length !== 1 || !a || a.id !== starterId || a.state !== 'starter') badA(n, `starter asset ${starterId} changed; refusing automatic deletion`);
          starter(a, n, b, sh, current);
          try {
            gh(['api', '--method', 'DELETE', `${relP}/assets/${starterId}`]);
          } catch (e) {
            fail(`Unable to delete starter asset "${n}" (${starterId}) from draft release ${repo}@${tag}: ${eMsg(e)}`);
          }
          assertB();
          must(!assetList(byId(id, dr)).some((asset) => asset.name === n), 'Starter asset still present');
        } else {
          must(current.draft === dr && !assetList(current).some((asset) => asset.name === n), 'Release changed before upload');
        }
        const up = pJson(
          str(runIn(ex, ghTool.bin, [...sp(`api --method POST https://uploads.github.com/${relP}/${id}/assets?name=${enc(n)} -H`), `Content-Type: ${OCT}`, '-H', `Content-Length: ${b.byteLength}`, '--input', '-'], cwd, gE, b)),
          n,
        );
        must(isObj(up) && posI(up.id) && up.name === n && okUp(up), `Upload "${n}"`);
        assertB();
        byId(id, dr);
      }
      const verifyAssets = (draft) => {
        const identity = r => jcs(assetList(r).map(({ id, name, size, state, digest }) => [id, name, size ?? null, state ?? null, digest ?? null]));
        assertB();
        const before = byId(id, draft);
        must(!miss(before).length, 'Assets');
        assertB();
        must(identity(byId(id, draft)) === identity(before), 'Assets');
      };
      verifyAssets(dr);
      if (dr) {
        chkR(pJson(gh(sp(`api --method PATCH ${relP}/${id} -F draft=false`)), tag), false, id);
        verifyAssets(false);
      }
      return out(!dr && !m.length ? A_VE : cr ? 'created' : 'updated');
    });
  },
  readStageManifestSync = (sd, iOrR, mR) => {
    const hi = isObj(iOrR);
    chkBDir(sd, hi ? mR : iOrR);
    const manifest = withPinnedStageDir(sd, (pin) => {
      const stat = stageFileStat(MF);
      pin();
      return rdPin(MF, pres(sd), stat, DL_M);
    });
    return pMan(utf8(manifest), hi ? iOrR : undefined);
  },
  parseArgs = (argv) => {
    must(isArr(argv), 'argv');
    if (!argv.length) return { step: undefined };
    if (argv.length === 2 && argv[0] === '--step') {
      const v = argv[1];
      return hasTxt(v) && !v.startsWith('-') && STEPS.has(v) ? { step: v } : fail(`Invalid --step "${v}"`);
    }
    fail(argv.includes('--step') ? 'Invalid --step' : `Unknown CLI arguments: ${argv.map(str).join(' ')}`);
  },
  runReleaseWorkflow = async (o = {}) => {
    const step = isDef(o.argv) ? parseArgs(o.argv).step : o.step,
      env = o.env ?? PENV;
    must(!isDef(step) || STEPS.has(step), 'Invalid --step');
    must(isDef(o.worktreeRoot) || !isDef(env[K_RWR]) || hasTxt(env[K_RWR]), `Invalid ${K_RWR}`);
    const rt = resRt(o.worktreeRoot, env),
      ex = exOf(o),
      fi = o.fetchImpl ?? globalThis.fetch,
      tagInfo = vTag(rt, env, undefined, ex),
      sOpt = o[K_SD] ?? env[K_RSD],
      packed =
        step === S_SN || step === S_PG
          ? (() => {
              must(sOpt, `Missing ${K_RSD}`);
              const sd = pres(sOpt);
              return { ...readStageManifestSync(sd, tagInfo, rt), [K_SD]: sd };
            })()
          : await packReleaseStage({
              [K_RR]: rt,
              [K_PV]: tagInfo[K_PV],
              [K_SD]: sOpt,
              env,
              [K_EX]: ex,
            });
    if (step === S_PK) return { tagInfo, packed };
    try {
      const ctx = { ...tagInfo, ...packed, [K_RR]: rt, env, fetchImpl: fi, [K_EX]: ex };
      return {
        tagInfo,
        packed,
        npmResult: step !== S_PG ? await stagePublishNpmPackage(ctx) : undefined,
        githubResult: step !== S_SN ? publishGitHubRelease(ctx) : undefined,
      };
    } finally {
      if (!step && !sOpt) cleanStage(packed[K_SD]);
    }
  };
export {
  REG as CANONICAL_NPM_REGISTRY,
  ALLOWED_KEYS as ALLOWED_MANIFEST_KEYS,
  GIT_AL as RELEASE_GIT_ENV_ALLOWLIST,
  gitShowSha256,
  artDig as computeArtifactDigests,
  csLine as formatSha256ChecksumLine,
  normReg as normalizeRegistryUrl,
  assertCanonicalNpmRegistryUrl,
  ghSlug as parseCanonicalGitHubRepoSlug,
  tarMan as extractTarballPackageManifestSync,
  withSnap as withImmutablePublicationSnapshot,
  recoverStageJournalSync as recoverStageReplaceJournalSync,
  packReleaseStage as packAndStageReleaseArtifacts,
  stagePublishNpmPackage,
  prepareDownloadedStageDirSync,
  publishGitHubRelease,
  readStageManifestSync,
  parseArgs as parseReleaseHelperArgs,
  runReleaseWorkflow,
  resGit as resolveTrustedReleaseGitSync,
  createSanitizedReleaseGitEnv,
  chkChain as assertTrustedNonReplaceableParentChainSync,
  chkBound as assertExternalStagePathBoundarySync,
  chkPrivExt as assertPrivateExternalDirSync,
  rdFile as readRegularFileBytesNoFollowSync,
  wrStage as writeStageFileSync,
  cleanStage as cleanStageDirSync,
  checkoutStamp,
  verifyReleaseTagAndCommit,
  lockStage as acquireShortStageCommitLockSync,
};
if (PAV[1] && pres(PAV[1]) === fileURLToPath(import.meta.url)) {
  const die = (e, c) => (
    PERR.write(`[release-helper] ERROR: ${eMsg(e)}
`),
    pEx(c)
  );
  let p;
  try {
    p = parseArgs(PAV.slice(2));
  } catch (e) {
    die(e, 2);
  }
  runReleaseWorkflow({ step: p.step }).catch((e) => die(e, 1));
}
