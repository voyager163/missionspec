import { execFileSync as exSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import * as fs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
type S = string;
type ExecFn = typeof exSync;
type Opts = Record<S, any>;
type TarSpec = [S, S | Buffer, S?];
type TmpRoot = [S, S, S];
const IS_POSIX = process.platform !== 'win32';
const originalPath = process.env.PATH,
  safeTools = fs.mkdtempSync(path.join(homedir(), '.missionspec-release-tools-'));
fs.chmodSync(safeTools, 0o755);
for (const name of ['node', 'node.exe', 'npm', 'npm.exe', 'gh', 'gh.exe']) {
  const file = path.join(safeTools, name);
  fs.writeFileSync(file, '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}
process.env.PATH = [safeTools, originalPath ?? ''].join(path.delimiter);
afterAll(() => {
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  fs.rmSync(safeTools, { recursive: true, force: true });
});
const isNpm = (b: S, a: S[] = []) => isAbs(b) && (/^npm(?:-cli\.js|\.exe|\.cmd)?$/i.test(bn(b)) || (/node(?:\.exe)?$/i.test(bn(b)) && /npm-cli\.js$/i.test(a[0] ?? '')));
const isGh = (b: S) => isAbs(b) && /^gh(?:\.exe)?$/i.test(bn(b));
const npmArgs = (b: S, a: S[]) => (/node(?:\.exe)?$/i.test(bn(b)) && /npm-cli\.js$/i.test(a[0] ?? '') ? a.slice(1) : a);
const downloadFixture = (r: Repo) => {
  const d = r.mStg();
  w4(
    pj(d, MF),
    jstr({
      schemaVersion: 1,
      packageName: r.packageName,
      packageVersion: VER,
      githubRepo: SLUG,
      expectedTag: TAG,
      headCommit: r.head,
      qualificationBundleSha256: sha(rFile(pj(d, BF))),
      filename: TGZ,
      checksumFilename: CS,
      digests: r.digests,
    }),
  );
  return d;
};

async function isolatedRelease(overrides: Opts, callback: (helper: any) => unknown) {
  vi.resetModules();
  vi.doMock('node:fs', () => ({ ...fs, ...overrides }));
  try {
    return await callback(await import(RH));
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
}

describe('release-helper security regressions', { timeout: 120000 }, () => {
  it('pins npm and gh, sanitizes inherited paths and allowlists tool environments', async () => {
    const r = getRepo(),
      sd = aTmp(),
      state: Opts = {},
      root = r.root,
      tool = (b: S, a: S[], o?: Opts) => {
        if (isNpm(b, a)) {
          const args = npmArgs(b, a);
          if (args[0] === 'pack') {
            state.pack = { b, args, env: o?.env };
            return r.mEx()(b, a, o);
          }
          state.publish = { b, args, env: o?.env };
          return '';
        }
        if (isGh(b)) {
          state.gh = { b, env: o?.env };
          return r.mEx()(b, a, o);
        }
        return r.mEx()(b, a, o);
      };
    const decoy = mkTmp('evil', 0o755);
    for (const name of ['npm', 'npm.cmd', 'npm.exe', 'gh', 'gh.exe', 'node', 'node.exe']) wFile(pj(decoy, name), 'bad', { mode: 0o755 });
    const writable = pj(safeTools, 'group-writable');
    fs.mkdirSync(writable, { mode: 0o775 });
    fs.chmodSync(writable, 0o775);
    for (const name of ['npm', 'npm.exe', 'gh', 'gh.exe', 'node', 'node.exe']) {
      const file = pj(writable, name);
      wFile(file, 'bad', { mode: 0o755 });
      chmod(file, 0o755);
    }
    const supplied = {
      ...r.tagEnv,
      PATH: [writable, decoy, r.root, PENV.PATH ?? ''].join(DELIM),
      NODE_OPTIONS: '--require=/bad',
      GITHUB_TOKEN: 'hidden',
      NPM_TOKEN: 'hidden',
      npm_config_onload_script: 'bad',
      npm_config_registry: REG,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/',
      CI: 'true',
      GITHUB_ACTIONS: 'true',
      GITHUB_SHA: r.head,
      GITHUB_REF: 'refs/heads/develop',
      GITHUB_REF_TYPE: 'branch',
      GITHUB_REF_NAME: 'develop',
      GITHUB_REPOSITORY_ID: '123',
      GITHUB_REPOSITORY_OWNER: 'voyager163',
      GITHUB_REPOSITORY_OWNER_ID: '456',
      GITHUB_RUN_ID: '42',
      GITHUB_RUN_ATTEMPT: '2',
      GITHUB_WORKFLOW_REF: 'voyager163/missionspec/.github/workflows/release.yml@refs/heads/develop',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      RUNNER_ENVIRONMENT: 'github-hosted',
      CANDIDATE_COMMIT_SHA: r.head,
      TRUSTED_PROTECTED_BASE_SHA: r.head,
    };
    const packed = await r.pack({ sd, env: supplied, ex: asEx(tool) });
    ok(state.pack);
    ok(state.pack.b);
    expect(state.pack.b).not.toBe('npm');
    expect(state.pack.env.PATH).not.toContain(decoy);
    expect(state.pack.env.PATH).not.toContain(r.root);
    expect(state.pack.env.NODE_OPTIONS).toBe(U);
    expect(state.pack.env.NPM_TOKEN).toBe(U);
    expect(state.pack.env.npm_config_onload_script).toBe(U);
    expect(state.pack.env.npm_config_registry).toBe(REG);
    expect(state.pack.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBe(U);
    if (IS_POSIX) expect(state.pack.env.PATH).not.toContain(writable);
    await r.sNpm({ sd, env: supplied, ex: asEx(tool) });
    ok(state.publish);
    expect(state.publish.env.PATH).not.toContain(decoy);
    expect(state.publish.env.NODE_OPTIONS).toBe(U);
    expect(state.publish.env.NPM_TOKEN).toBe(U);
    expect(state.publish.env.GITHUB_TOKEN).toBe(U);
    expect(state.publish.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBe('oidc');
    expect(state.publish.args).toContain('publish');
    for (const key of [
      'CI',
      'GITHUB_ACTIONS',
      'GITHUB_SHA',
      'GITHUB_REF',
      'GITHUB_REF_TYPE',
      'GITHUB_REF_NAME',
      'GITHUB_REPOSITORY_ID',
      'GITHUB_REPOSITORY_OWNER',
      'GITHUB_REPOSITORY_OWNER_ID',
      'GITHUB_RUN_ID',
      'GITHUB_RUN_ATTEMPT',
      'GITHUB_WORKFLOW_REF',
      'GITHUB_SERVER_URL',
      'GITHUB_EVENT_NAME',
      'RUNNER_ENVIRONMENT',
    ] as const)
      expect(state.publish.env[key]).toBe(supplied[key]);
    if (IS_POSIX) expect(state.publish.env.PATH).not.toContain(writable);
    r.pGh({ sd, env: { ...supplied, GH_TOKEN: 'allowed' }, ex: asEx(tool) });
    ok(state.gh);
    expect(state.gh.b).not.toBe('gh');
    expect(state.gh.env.PATH).not.toContain(decoy);
    expect(state.gh.env.PATH).not.toContain(root);
    expect(state.gh.env.GH_TOKEN).toBe('allowed');
    expect(state.gh.env.NODE_OPTIONS).toBe(U);
    expect(state.gh.env.GITHUB_TOKEN).toBe(U);
    expect(packed.stageDir).toBe(rp(sd));
    await rj(r.sNpm({ sd: r.mStg(), env: { ...supplied, GITHUB_REF: 'refs/heads/not-develop' } }), /npm provenance GITHUB_REF/);
    await rj(
      r.sNpm({
        sd: r.mStg(),
        env: {
          ...supplied,
          GITHUB_WORKFLOW_REF: 'voyager163/missionspec/.github/workflows/release.yml@refs/heads/not-develop',
        },
      }),
      /npm provenance GITHUB_WORKFLOW_REF/,
    );
  });

  it('pins download parent and root before enumeration and each file before reading', async () => {
    const r = getRepo(),
      source = downloadFixture(r),
      parent = dn(source),
      old = `${source}-old`,
      saved = lsDir(source),
      calls: string[] = [];
    let kernelBlocked = false;
    const real = fs.readdirSync;
    await isolatedRelease(
      {
        readdirSync: (...args: any[]) => {
          if (args[0] === '.' && rp(cwd()) === source) {
            if (!IS_POSIX) {
              try {
                rename(source, old);
              } catch (err) {
                if (!['EBUSY', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
                kernelBlocked = true;
                return saved;
              }
            } else rename(source, old);
            mk7(source);
            w4(pj(source, 'wrong'), 'x');
            return saved;
          }
          return (real as any)(...args);
        },
      },
      (h) => {
        let failure: unknown;
        try {
          h.prepareDownloadedStageDirSync(source, aTmp(), r.root);
        } catch (err) {
          failure = err;
        }
        if (!kernelBlocked) {
          expect(failure).toBeInstanceOf(Error);
          expect(String(failure)).toMatch(DIR_RE);
        } else if (failure) {
          expect(String(failure)).toMatch(DIR_RE);
        }
      },
    );
    if (IS_POSIX) {
      expect(lsDir(parent)).toContain(bn(old));
      rmDir(source, RM_RF);
      rename(old, source);
    } else if (exists(old)) {
      rmDir(source, RM_RF);
      rename(old, source);
    }
    const second = downloadFixture(r),
      cs = pj(second, CS),
      original = fs.readSync,
      ino = inoOf(cs);
    await isolatedRelease(
      {
        readSync: (fd: number, ...args: any[]) => {
          const match = fs.fstatSync(fd, { bigint: T }).ino.toString() === inoOf(pj(second, MF));
          if (match && !exists(`${cs}-old`)) {
            rename(cs, `${cs}-old`);
            w4(cs, r.cs);
          }
          calls.push(fs.fstatSync(fd, { bigint: T }).ino.toString());
          return (original as any)(fd, ...args);
        },
      },
      (h) => th(() => h.prepareDownloadedStageDirSync(second, aTmp(), r.root), DIR_RE),
    );
    expect(calls).not.toContain(ino);
    expect(exists(`${cs}-old`)).toBe(T);
  });

  it('validates exact names and all download caps before reading other artifacts', async () => {
    const r = getRepo(),
      names = [MF, CS, BF, TGZ],
      make = (extra?: string) => {
        const d = downloadFixture(r);
        if (extra) w4(pj(d, extra), 'x');
        return d;
      };
    for (const [name, cap] of [
      [MF, 65536],
      [CS, 4096],
      [BF, 4 * 1024 * 1024],
      [TGZ, 32 * 1024 * 1024],
    ] as const) {
      const d = make(),
        reads: string[] = [],
        byIno = new Map(names.map((n) => [inoOf(pj(d, n)), n])),
        real = fs.readSync;
      if (name === MF) rewrRo(pj(d, name), 'X'.repeat(cap + 1));
      else {
        chmod(pj(d, name), 0o600);
        fs.truncateSync(pj(d, name), cap + 1);
      }
      await isolatedRelease(
        {
          readSync: (fd: number, ...args: any[]) => {
            const ino = fs.fstatSync(fd, { bigint: T }).ino.toString();
            reads.push(byIno.get(ino) ?? 'other');
            return (real as any)(fd, ...args);
          },
        },
        (h) => th(() => h.prepareDownloadedStageDirSync(d, aTmp(), r.root), new RegExp(`Size>${cap}`)),
      );
      expect([...new Set(reads)]).toEqual(name === MF ? [] : [MF]);
    }
    const d = make(),
      reads: string[] = [],
      real = fs.readSync;
    chmod(pj(d, TGZ), 0o600);
    chmod(pj(d, BF), 0o600);
    fs.truncateSync(pj(d, TGZ), 32 * 1024 * 1024);
    fs.truncateSync(pj(d, BF), 4 * 1024 * 1024);
    await isolatedRelease(
      {
        readSync: (fd: number, ...args: any[]) => {
          reads.push(fd.toString());
          return (real as any)(fd, ...args);
        },
      },
      (h) => th(() => h.prepareDownloadedStageDirSync(d, aTmp(), r.root), /Size/),
    );
    expect(new Set(reads).size).toBe(1);
    const invalid = make();
    rewrRo(pj(invalid, MF), '{"schemaVersion":1,"schemaVersion":1}');
    th(() => prepDl(invalid, aTmp(), r.root), /Duplicate/i);
    th(() => prepDl(make('extra'), aTmp(), r.root), /Unexpected stage files/);
    const missing = make();
    unlink(pj(missing, CS));
    w4(pj(missing, 'wrong.sha256'), 'x');
    th(() => prepDl(missing, aTmp(), r.root), /Unexpected stage files/);
  });

  it('retries downloaded stage replacement after journal recovery and rejects mismatched or orphan stages', async () => {
    const repo = getRepo(),
      source = downloadFixture(repo),
      parent = mkTmp('download-recovery');
    for (const hook of [H_ABK, H_ACM]) {
      const stage = pj(parent, hook);
      mk7(stage);
      let journal = '',
        backup = '',
        next = '',
        nextIno = '';
      th(
        () =>
          prepDl(
            source,
            stage,
            repo.root,
            repo.tagEnv,
            {
              skipRollback: true,
              [hook]: (event: Opts) => {
                journal = pj(parent, event[K_JL]);
                backup = pj(parent, event[K_BL]);
                next = pj(parent, event[K_NL]);
                nextIno = inoOf(hook === H_ABK ? next : stage);
                die('interrupted download');
              },
            },
            repo.mEx(),
          ),
        /interrupted download/,
      );
      expect(exists(journal)).toBe(true);
      expect(prepDl(source, stage, repo.root, repo.tagEnv, {}, repo.mEx())).toBe(rp(stage));
      expect(inoOf(stage)).toBe(nextIno);
      expect(rdMan(stage, repo.root).filename).toBe(TGZ);
      expect(sha(rFile(pj(stage, TGZ)))).toBe(repo.digests.sha256);
      for (const p of [journal, backup, next, `${stage}.lock`]) expect(exists(p)).toBe(false);
    }
    const pre = pj(parent, 'pre-backup');
    mk7(pre);
    let nextPre = '';
    th(() => prepDl(source, pre, repo.root, repo.tagEnv, { skipRollback: T, [H_BBK]: (e: Opts) => { nextPre = pj(parent, e[K_NL]); die('interrupted'); } }, repo.mEx()), /interrupted/);
    w4(pj(nextPre, 'extra'), 'x');
    th(() => prepDl(source, pre, repo.root, repo.tagEnv, {}, repo.mEx()), /Unrecognized/);
    isHere(pj(nextPre, 'extra'));
    isHere(`${pre}${JSFX}`);
    unlink(pj(nextPre, 'extra'));
    rewrRo(pj(nextPre, CS), 'x'.repeat(rFile(pj(nextPre, CS)).length));
    th(() => prepDl(source, pre, repo.root, repo.tagEnv, {}, repo.mEx()), /Unrecognized/);
    isHere(`${pre}${JSFX}`);
    rewrRo(pj(nextPre, CS), rFile(pj(source, CS)));
    let removed = F;
    await isolatedRelease(
      { unlinkSync: (p: S) => { fs.unlinkSync(p); if (path.resolve(p).startsWith(`${nextPre}${path.sep}`) && !removed) { removed = T; die('cleanup interrupted'); } } },
      (h) => th(() => h.prepareDownloadedStageDirSync(source, pre, repo.root, repo.tagEnv, {}, repo.mEx()), /cleanup interrupted/),
    );
    isGone(`${pre}${JSFX}`);
    be(prepDl(source, pre, repo.root, repo.tagEnv, {}, repo.mEx()), rp(pre));
    const stage = pj(parent, 'mismatch');
    mk7(stage);
    th(
      () =>
        prepDl(
          source,
          stage,
          repo.root,
          repo.tagEnv,
          {
            skipRollback: true,
            [H_ACM]: () => die('interrupted download'),
          },
          repo.mEx(),
        ),
      /interrupted download/,
    );
    const mismatch = downloadFixture(repo);
    const manifest = rJson(pj(mismatch, MF));
    rewrRo(pj(mismatch, MF), jstr({ ...manifest, digests: { ...manifest.digests, sha256: 'f'.repeat(64) } }));
    th(() => prepDl(mismatch, stage, repo.root, repo.tagEnv, {}, repo.mEx()), /Recovered release stage mismatch/);
    expect(exists(`${stage}${JSFX}`)).toBe(false);
    expect(prepDl(source, stage, repo.root, repo.tagEnv, {}, repo.mEx())).toBe(rp(stage));
    expect(sha(rFile(pj(stage, TGZ)))).toBe(repo.digests.sha256);
    const orphan = pj(parent, 'orphan');
    mk7(orphan);
    w4(pj(orphan, 'keep'), 'keep');
    w6(`${orphan}${JSFX}.tmp-${DP2}`, 'orphan');
    th(() => prepDl(source, orphan, repo.root, repo.tagEnv, {}, repo.mEx()), EMP_RE);
    expect(rText(pj(orphan, 'keep'))).toBe('keep');
    expect(exists(`${orphan}${JSFX}.tmp-${DP2}`)).toBe(false);
  });

  it('rejects checkout drift during downloaded-stage ancestry verification', async () => {
    const r = mkRepo(), source = downloadFixture(r), sd = aTmp('checkout-drift'), base = gitIn(r.root, 'rev-parse', 'HEAD~1'), ex = r.mEx();
    const drift = asEx((b: S, a: S[], o?: Opts) => {
      const out = ex(b, a, o);
      if (isGitBin(b) && a[0] === 'merge-base') co(r.root, '-f', '--detach', base);
      return out;
    });
    th(() => prepDl(source, sd, r.root, r.tagEnv, {}, drift), /HEAD/);
    isGone(sd);
    co(r.root, '-f', '--detach', r.head);
    be(prepDl(source, sd, r.root, r.tagEnv, {}, ex), rp(sd));
    th(() => prepDl(source, sd, r.root, r.tagEnv, {}, drift), /Drifted|HEAD/);
    co(r.root, '-f', '--detach', r.head);
    const packed = aTmp('pack-checkout-drift');
    let merges = 0;
    const packDrift = asEx((b: S, a: S[], o?: Opts) => {
      const out = ex(b, a, o);
      if (isGitBin(b) && a[0] === 'merge-base' && ++merges === 3) co(r.root, '-f', '--detach', base);
      return out;
    });
    await rj(r.pack({ sd: packed, ex: packDrift }), /HEAD|Drifted/);
    isGone(packed);
  });

  const stageCheckout = async (h: any, r: Repo, mode: 'pack' | 'download', sd: S, ex: ExecFn, hooks?: Opts) =>
    mode === 'pack'
      ? h.packAndStageReleaseArtifacts({ realRoot: r.root, env: r.tagEnv, stageDir: sd, packageVersion: VER, execFileImpl: ex, hooks })
      : h.prepareDownloadedStageDirSync(downloadFixture(r), sd, r.root, r.tagEnv, hooks, ex);
  const checkoutMutation = (r: Repo, kind: 'checkout' | 'package' | 'harness') => {
    const file = wt(r.root, kind === 'harness' ? HREL : PJ),
      original = rFile(file),
      branch = gitIn(r.root, 'symbolic-ref', '--short', 'HEAD'),
      tip = kind === 'checkout' ? gitIn(r.root, 'commit-tree', 'HEAD^{tree}', '-p', r.head, '-m', 'checkout drift') : '';
    return {
      change: () => kind === 'checkout' ? co(r.root, '-f', '--detach', tip) : wFile(file, bCat([original, bufOf('\n')])),
      restore: () => kind === 'checkout' ? co(r.root, '-f', branch) : wFile(file, original),
    };
  };
  const gitRefPath = (r: Repo, ref: S) => wt(r.root, `.git/${ref}`, '.git');
  const writeGitRef = (r: Repo, ref: S, value: S) => {
    const file = gitRefPath(r, ref);
    mkDir(dn(file), REC);
    wFile(file, value);
  };
  const indirectCheckout = (r: Repo, alias: S, middle: S, target: S) => {
    writeGitRef(r, alias, `ref: ${middle}\n`);
    writeGitRef(r, middle, `ref: ${target}\n`);
    writeGitRef(r, target, `${r.head}\n`);
    gitIn(r.root, 'symbolic-ref', 'HEAD', alias);
  };
  const interruptedStage = async (r: Repo, mode: 'pack' | 'download', sd: S, hook: S) => {
    mk7(sd);
    let backup = '',
      nextIno = '';
    await rj(
      stageCheckout(rh, r, mode, sd, r.mEx(), {
        skipRollback: T,
        [hook]: (event: Opts) => {
          backup = pj(dn(sd), event[K_BL]);
          nextIno = inoOf(hook === H_ABK ? pj(dn(sd), event[K_NL]) : sd);
          die('interrupted stage');
        },
      }),
      /interrupted stage/,
    );
    isHere(`${sd}${JSFX}`);
    isHere(backup);
    return { backup, nextIno };
  };

  it('rejects checkout, package and harness drift during final staging child processes', async () => {
    for (const mode of ['pack', 'download'] as const)
      for (const child of ['merge-base', 'HEAD'] as const)
        for (const kind of ['checkout', 'package', 'harness'] as const) {
          const r = mkRepo(),
            sd = aTmp(`${mode}-${child}-${kind}`),
            mutation = checkoutMutation(r, kind),
            ex = r.mEx(),
            target = mode === 'pack' ? 3 : child === 'merge-base' ? 1 : 2;
          let calls = 0,
            changed = F;
          const drift = asEx((b, a, o) => {
            const out = ex(b, a, o);
            if (isGitBin(b) && (child === 'merge-base' ? a[0] === child : a[0] === 'rev-parse' && a[1] === child) && ++calls === target) {
              if (child === 'HEAD') be(String(out).trim(), r.head);
              mutation.change();
              changed = T;
            }
            return out;
          });
          await rj(stageCheckout(rh, r, mode, sd, drift), kind === 'checkout' && child === 'merge-base' ? /HEAD|Drifted/ : /Drifted/);
          be(changed, T);
          be(calls, target);
          goneAll([sd, `${sd}.lock`]);
          mutation.restore();
          await stageCheckout(rh, r, mode, sd, ex);
          isHere(pj(sd, MF));
          goneAll([`${sd}.lock`]);
        }
  });

  it('rejects artifact-time package and harness drift even if the final HEAD child restores it', async () => {
    for (const [mode, kind] of [['pack', 'package'], ['pack', 'harness'], ['download', 'package'], ['download', 'harness']] as const) {
      const r = mkRepo(),
        sd = aTmp(`${mode}-transient-${kind}`),
        mutation = checkoutMutation(r, kind),
        ex = r.mEx(),
        targetMerges = mode === 'pack' ? 3 : 1,
        targetHeads = mode === 'pack' ? 3 : 2;
      let merges = 0,
        heads = 0,
        changed = F,
        restored = F;
      const drift = asEx((b, a, o) => {
        const out = ex(b, a, o);
        if (isGitBin(b) && a[0] === 'merge-base' && ++merges === targetMerges) {
          mutation.change();
          changed = T;
        }
        if (isGitBin(b) && a[0] === 'rev-parse' && a[1] === 'HEAD' && ++heads === targetHeads && changed) {
          mutation.restore();
          restored = T;
        }
        return out;
      });
      await rj(stageCheckout(rh, r, mode, sd, drift), /Drifted/);
      be(changed, T);
      be(restored, T);
      goneAll([sd, `${sd}.lock`]);
    }
  });

  it('rejects checkout drift during recovered-stage ancestry and HEAD verification without disturbing recovered artifacts', async () => {
    for (const mode of ['pack', 'download'] as const)
      for (const hook of [H_ABK, H_ACM])
        for (const [child, kind] of [['merge-base', 'checkout'], ['merge-base', 'harness'], ['HEAD', 'checkout'], ['HEAD', 'harness']] as const) {
          const r = mkRepo(),
            sd = aTmp(`${mode}-${hook}-${child}-${kind}`),
            mutation = checkoutMutation(r, kind),
            ex = r.mEx(),
            { backup, nextIno } = await interruptedStage(r, mode, sd, hook),
            target = child === 'HEAD' || mode === 'pack' ? 2 : 1;
          let calls = 0,
            packs = 0,
            changed = F;
          const drift = asEx((b, a, o) => {
            const out = ex(b, a, o);
            if (isNpm(b, a) && npmArgs(b, a)[0] === 'pack') packs++;
            if (isGitBin(b) && (child === 'merge-base' ? a[0] === child : a[0] === 'rev-parse' && a[1] === child) && ++calls === target) {
              if (child === 'HEAD') be(String(out).trim(), r.head);
              mutation.change();
              changed = T;
            }
            return out;
          });
          await rj(stageCheckout(rh, r, mode, sd, drift), mode === 'pack' && child === 'merge-base' && kind === 'checkout' ? /headCommit!=HEAD/ : /Drifted/);
          be(changed, T);
          be(calls, target);
          be(packs, 0);
          be(inoOf(sd), nextIno);
          eq(rdMan(sd, r.root).digests, r.digests);
          be(sha(rFile(pj(sd, TGZ))), r.digests.sha256);
          goneAll([backup, `${sd}${JSFX}`, `${sd}.lock`]);
          mutation.restore();
          be(rdMan(sd, r.vt(), r.root).headCommit, r.head);
          await stageCheckout(rh, r, mode, sd, ex);
          be(inoOf(sd), nextIno);
        }
  });

  it('rejects recovered-stage artifact drift even if the final HEAD subprocess restores it', async () => {
    for (const [mode, kind] of [['pack', 'package'], ['pack', 'harness'], ['download', 'package'], ['download', 'harness']] as const) {
      const r = mkRepo(),
        sd = aTmp(`${mode}-recovered-transient-${kind}`),
        mutation = checkoutMutation(r, kind),
        ex = r.mEx(),
        { backup, nextIno } = await interruptedStage(r, mode, sd, H_ACM);
      let merges = 0,
        heads = 0,
        changed = F,
        restored = F;
      const drift = asEx((b, a, o) => {
        const out = ex(b, a, o);
        if (isGitBin(b) && a[0] === 'merge-base' && ++merges === (mode === 'pack' ? 2 : 1)) {
          mutation.change();
          changed = T;
        }
        if (isGitBin(b) && a[0] === 'rev-parse' && a[1] === 'HEAD' && ++heads === 2 && changed) {
          mutation.restore();
          restored = T;
        }
        return out;
      });
      await rj(stageCheckout(rh, r, mode, sd, drift), /Drifted/);
      be(changed, T);
      be(restored, T);
      be(inoOf(sd), nextIno);
      be(sha(rFile(pj(sd, TGZ))), r.digests.sha256);
      goneAll([backup, `${sd}${JSFX}`, `${sd}.lock`]);
      be(prepDl(downloadFixture(r), sd, r.root, r.tagEnv, {}, ex), rp(sd));
      be(inoOf(sd), nextIno);
    }
  });

  it('rechecks the original checkout stamp under the staging lock', async () => {
    for (const mode of ['pack', 'download'] as const)
      for (const kind of ['checkout', 'package', 'harness'] as const) {
        const r = mkRepo(),
          sd = aTmp(`${mode}-locked-${kind}`),
          mutation = checkoutMutation(r, kind),
          ex = r.mEx();
        let changed = F;
        await isolatedRelease(
          {
            linkSync: (old: S, next: S) => {
              const result = fs.linkSync(old, next);
              if (bn(next) === `${bn(sd)}.lock` && !changed) {
                isHere(`${sd}.lock`);
                mutation.change();
                changed = T;
              }
              return result;
            },
          },
          async (h) => {
            await rj(stageCheckout(h, r, mode, sd, ex), /Drifted/);
            be(changed, T);
            goneAll([sd, `${sd}.lock`]);
            mutation.restore();
            await stageCheckout(h, r, mode, sd, ex);
            isHere(pj(sd, MF));
            goneAll([`${sd}.lock`]);
          },
        );
      }
  });

  it('fingerprints the descriptor-verified qualification harness in the checkout stamp', () => {
    const r = mkRepo(),
      harness = wt(r.root, HREL),
      original = rh.checkoutStamp(r.root),
      changed = `${H_SRC}// checkout drift\n`;
    be(JSON.parse(original).at(-1), H_SHA);
    wFile(harness, changed);
    const drifted = rh.checkoutStamp(r.root);
    ne(drifted, original);
    be(JSON.parse(drifted).at(-1), sha(changed));
    wFile(harness, H_SRC);
    be(rh.checkoutStamp(r.root), original);
    if (IS_POSIX) {
      const outside = aTmp('outside-harness');
      wFile(outside, H_SRC);
      unlink(harness);
      symlink(outside, harness);
      th(() => rh.checkoutStamp(r.root), /Symlink is not permitted/);
    }
  });

  it('tracks every symbolic ref and the terminal loose or packed OID', () => {
    const r = mkRepo(),
      alias = 'refs/heads/release-alias',
      middle = 'refs/remotes/origin/release-middle',
      target = 'refs/heads/release-terminal',
      other = 'refs/heads/release-other',
      base = gitIn(r.root, 'rev-parse', 'HEAD~1');
    indirectCheckout(r, alias, middle, target);
    const original = rh.checkoutStamp(r.root);
    be(gitHead(r.root), r.head);
    for (const ref of [alias, middle, target]) expect(original).toContain(ref);
    expect(original).toContain(r.head);
    writeGitRef(r, target, `${base}\n`);
    const loose = rh.checkoutStamp(r.root);
    ne(loose, original);
    expect(loose).toContain(base);
    be(gitHead(r.root), base);
    writeGitRef(r, target, `${r.head}\n`);
    be(rh.checkoutStamp(r.root), original);
    writeGitRef(r, other, `${r.head}\n`);
    writeGitRef(r, middle, `ref: ${other}\n`);
    ne(rh.checkoutStamp(r.root), original);
    writeGitRef(r, middle, `ref: ${target}\n`);
    unlink(gitRefPath(r, target));
    writeGitRef(r, 'packed-refs', `# pack-refs with: peeled fully-peeled sorted\n${r.head} ${target}\n`);
    const packed = rh.checkoutStamp(r.root);
    ne(packed, original);
    expect(packed).toContain(r.head);
    be(gitHead(r.root), r.head);
    writeGitRef(r, 'packed-refs', `# pack-refs with: peeled fully-peeled sorted\n${base} ${target}\n`);
    const packedDrift = rh.checkoutStamp(r.root);
    ne(packedDrift, packed);
    expect(packedDrift).toContain(base);
    be(gitHead(r.root), base);
    writeGitRef(r, target, `${r.head}\n`);
    expect(rh.checkoutStamp(r.root)).toContain(r.head);
    be(gitHead(r.root), r.head);
    writeGitRef(r, middle, `ref: ${alias}\n`);
    th(() => rh.checkoutStamp(r.root), /Cyclic Git symbolic ref/);
  });

  it('preserves Unicode whitespace in indirect and packed branch names', () => {
    const r = mkRepo();
    for (const whitespace of ['\u00a0', '\u0085', '\u2003', '\u202f', '\u3000']) {
      const alias = `refs/heads/${whitespace}alias${whitespace}`,
        target = `refs/heads/${whitespace}terminal${whitespace}`;
      gitIn(r.root, 'check-ref-format', alias);
      gitIn(r.root, 'check-ref-format', target);
      writeGitRef(r, alias, `ref:\t  ${target}\r\n`);
      writeGitRef(r, target, `${r.head}\n`);
      gitIn(r.root, 'symbolic-ref', 'HEAD', alias);
      writeGitRef(r, 'HEAD', `ref:\t  ${alias}\r\n`);
      const loose = rh.checkoutStamp(r.root);
      expect(loose).toContain(alias);
      expect(loose).toContain(target);
      expect(loose).toContain(r.head);
      be(gitHead(r.root), r.head);
      unlink(gitRefPath(r, target));
      writeGitRef(r, 'packed-refs', `# pack-refs with: peeled fully-peeled sorted\n${r.head} ${target}\n`);
      const packed = rh.checkoutStamp(r.root);
      ne(packed, loose);
      expect(packed).toContain(alias);
      expect(packed).toContain(target);
      expect(packed).toContain(r.head);
      be(gitHead(r.root), r.head);
      unlink(gitRefPath(r, 'packed-refs'));
    }
  });

  it('rechecks indirect checkout drift under the staging lock without spawning Git', async () => {
    for (const mode of ['pack', 'download'] as const) {
      const r = mkRepo(),
        sd = aTmp(`${mode}-locked-indirect`),
        alias = 'refs/heads/release-alias',
        middle = 'refs/heads/release-middle',
        target = 'refs/heads/release-terminal',
        base = gitIn(r.root, 'rev-parse', 'HEAD~1'),
        ex = r.mEx();
      indirectCheckout(r, alias, middle, target);
      let changed = F,
        childWhileLocked = F;
      const guarded = asEx((b, a, o) => {
        if (isGitBin(b) && exists(`${sd}.lock`)) childWhileLocked = T;
        return ex(b, a, o);
      });
      await isolatedRelease(
        {
          linkSync: (old: S, next: S) => {
            const result = fs.linkSync(old, next);
            if (bn(next) === `${bn(sd)}.lock` && !changed) {
              isHere(`${sd}.lock`);
              writeGitRef(r, target, `${base}\n`);
              changed = T;
            }
            return result;
          },
        },
        async (h) => {
          await rj(stageCheckout(h, r, mode, sd, guarded), /Drifted/);
          be(changed, T);
          be(childWhileLocked, F);
          goneAll([sd, `${sd}.lock`]);
          be(gitHead(r.root), base);
          writeGitRef(r, target, `${r.head}\n`);
          await stageCheckout(h, r, mode, sd, ex);
          isHere(pj(sd, MF));
          isGone(`${sd}.lock`);
        },
      );
    }
  });

  const packStage = (h: any, r: Repo, sd: S, hooks?: Opts) => h.packAndStageReleaseArtifacts({ realRoot: r.root, env: r.tagEnv, stageDir: sd, packageVersion: VER, execFileImpl: r.mEx(), hooks });
  const fsError = (code: S) => Object.assign(Error(code), { code });
  const stageDescriptor = (p: S) => typeof p === 'string' && (bn(p).startsWith('.missionspec-stage-build-') || bn(p).startsWith('.missionspec-dl-stage-'));

  it('propagates per-file staging directory fsync failures', async () => {
    if (!IS_POSIX) return;
    for (const mode of ['pack', 'download'] as const) {
      const r = getRepo(),
        sd = aTmp(`${mode}-file-flush`),
        failure = fsError('EINVAL');
      let descriptor: number | null = null,
        failed = F;
      await isolatedRelease(
        {
          openSync: (p: S, flags: number, mode?: number) => {
            const fd = fs.openSync(p, flags, mode);
            if (stageDescriptor(p) && !isAbs(p)) descriptor = fd;
            return fd;
          },
          closeSync: (fd: number) => {
            if (fd === descriptor) descriptor = null;
            return fs.closeSync(fd);
          },
          fsyncSync: (fd: number) => {
            if (fd === descriptor && !failed) {
              failed = T;
              throw failure;
            }
            return fs.fsyncSync(fd);
          },
        },
        async (h) => {
          await expect(stageCheckout(h, r, mode, sd, r.mEx())).rejects.toBe(failure);
        },
      );
      be(failed, T);
      goneAll([sd, `${sd}.lock`]);
    }
  });

  it('retains and recovers a first-install stage after completed descriptor and rename failures', async () => {
    for (const mode of ['pack', 'download'] as const)
      for (const [fault, code] of [
        ['open', 'EACCES'],
        ...(IS_POSIX ? [['fsync', 'EINVAL'], ['fsync', 'EBADF'], ['fsync', 'ENOTSUP'], ['fsync', 'EIO']] as const : []),
        ['close', 'EBADF'],
        ['rename', 'EIO'],
      ] as const) {
        const r = getRepo(),
          sd = aTmp(`${mode}-${fault}-${code}`),
          journal = `${sd}${JSFX}`,
          sibling = `${sd}-unrelated`,
          failure = fsError(code);
        mk7(sibling);
        w6(pj(sibling, 'keep'), 'unrelated');
        let descriptor: number | null = null,
          failed = F,
          renamed = F,
          next = '',
          stagedIno = '';
        await isolatedRelease(
          {
            openSync: (p: S, flags: number, mode?: number) => {
              if (stageDescriptor(p) && isAbs(p) && exists(journal) && !failed && fault === 'open') {
                failed = T;
                throw failure;
              }
              const fd = fs.openSync(p, flags, mode);
              if (stageDescriptor(p) && isAbs(p) && exists(journal) && !failed) descriptor = fd;
              return fd;
            },
            closeSync: (fd: number) => {
              if (fd === descriptor) descriptor = null;
              else return fs.closeSync(fd);
              fs.closeSync(fd);
              if (fault === 'close' && !failed) {
                failed = T;
                throw failure;
              }
            },
            fsyncSync: (fd: number) => {
              if (fd === descriptor && fault === 'fsync' && !failed) {
                failed = T;
                throw failure;
              }
              return fs.fsyncSync(fd);
            },
            renameSync: (old: S, dest: S) => {
              if (stageDescriptor(old) && dest === bn(sd) && exists(journal) && fault === 'rename' && !failed) {
                failed = T;
                throw failure;
              }
              const result = fs.renameSync(old, dest);
              if (stageDescriptor(old) && dest === bn(sd)) renamed = T;
              return result;
            },
          },
          async (h) => {
            await expect(stageCheckout(h, r, mode, sd, r.mEx(), {
              onAfterJournalTmpWrite: (event: Opts) => {
                next = pj(dn(sd), event[K_NL]);
                stagedIno = inoOf(next);
              },
            })).rejects.toBe(failure);
            be(failed, T);
            be(renamed, F);
            isGone(sd);
            isHere(journal);
            isHere(next);
            isGone(`${sd}.lock`);
            eq(lsDir(next).sort(), [MF, ...SNS].sort());
            be(inoOf(next), stagedIno);
            const j = rJson(journal);
            eq([j.oldDirDev, j.oldDirIno, j.backupLeaf, j.nextDirDev, j.nextDirIno, j.finalLeaf], [null, null, null, devOf(next), stagedIno, bn(sd)]);
            be(j.expectedManifestSha256, sha(rFile(pj(next, MF))));
            be(rText(pj(sibling, 'keep')), 'unrelated');
            const retry = await stageCheckout(h, r, mode, sd, r.mEx());
            be(typeof retry === 'string' ? retry : retry.stageDir, rp(sd));
            be(renamed, T);
            be(inoOf(sd), stagedIno);
            be(sha(rFile(pj(sd, TGZ))), r.digests.sha256);
            be(rText(pj(sibling, 'keep')), 'unrelated');
            goneAll([journal, next, `${sd}.lock`]);
            be(lsDir(dn(sd)).some(stageDescriptor), F);
          },
        );
      }
  });

  it.skipIf(!IS_POSIX)('keeps rollback recovery material when the restored rename cannot flush', async () => {
    const r = getRepo(), sd = aTmp('rollback'), journal = `${sd}${JSFX}`;
    mk7(sd);
    let next = '';
    await isolatedRelease({ fsyncSync: (fd: number) => {
      if (next && exists(sd) && exists(journal)) throw fsError('EINVAL');
      fs.fsyncSync(fd);
    } }, (h) => rj(packStage(h, r, sd, { [H_ABK]: (e: Opts) => {
      next = pj(dn(sd), e[K_NL]);
      die('rollback');
    } }), /rollback/));
    isHere(journal);
    isHere(next);
    rh.recoverStageReplaceJournalSync(sd, r.root);
    goneAll([journal, next]);
  });

  it('restores an existing stage when the completed directory flush fails', async () => {
    if (!IS_POSIX) return;
    for (const mode of ['pack', 'download'] as const) {
      const r = getRepo(),
        sd = aTmp(`${mode}-rollback-flush`),
        failure = fsError('EINVAL');
      mk7(sd);
      const original = inoOf(sd);
      let descriptor: number | null = null,
        failed = F;
      await isolatedRelease(
        {
          openSync: (p: S, flags: number, mode?: number) => {
            const fd = fs.openSync(p, flags, mode);
            if (stageDescriptor(p) && isAbs(p) && exists(`${sd}.lock`)) descriptor = fd;
            return fd;
          },
          closeSync: (fd: number) => {
            if (fd === descriptor) descriptor = null;
            return fs.closeSync(fd);
          },
          fsyncSync: (fd: number) => {
            if (fd === descriptor && !failed) {
              failed = T;
              throw failure;
            }
            return fs.fsyncSync(fd);
          },
        },
        async (h) => {
          await expect(stageCheckout(h, r, mode, sd, r.mEx())).rejects.toBe(failure);
        },
      );
      be(failed, T);
      be(inoOf(sd), original);
      goneAll([`${sd}${JSFX}`, `${sd}.lock`]);
      be(lsDir(dn(sd)).some(stageDescriptor), F);
    }
  });

  it('recovers a first-install parent fsync failure without replacing unrelated contents', async () => {
    if (!IS_POSIX) return;
    for (const mode of ['pack', 'download'] as const) {
      const r = getRepo(),
        sd = aTmp(`${mode}-first-install`),
        parent = dn(sd),
        parentIno = inoOf(parent),
        journal = `${sd}${JSFX}`,
        sibling = `${sd}-unrelated`,
        saved = `${sd}-saved`,
        failure = fsError('EIO');
      w6(sibling, 'keep sibling');
      let renamed = F,
        fault = T,
        retryFault = F,
        openedFinal = F,
        failures = 0,
        next = '',
        installed = '';
      await isolatedRelease(
        {
          openSync: (p: S, flags: number, mode?: number) => {
            if (retryFault && p === bn(sd)) openedFinal = T;
            return fs.openSync(p, flags, mode);
          },
          renameSync: (old: S, dest: S) => {
            fs.renameSync(old, dest);
            if (dest === bn(sd) && stageDescriptor(old)) {
              renamed = T;
              next = pj(parent, old);
              installed = inoOf(sd);
            }
          },
          fsyncSync: (fd: number) => {
            if (renamed && fault && (!retryFault || openedFinal) && exists(journal) && fs.fstatSync(fd, { bigint: T }).ino.toString() === parentIno) {
              failures++;
              throw failure;
            }
            return fs.fsyncSync(fd);
          },
        },
        async (h) => {
          await expect(stageCheckout(h, r, mode, sd, r.mEx())).rejects.toBe(failure);
          be(failures, 1);
          be(inoOf(sd), installed);
          isHere(journal);
          isGone(next);
          isGone(`${sd}.lock`);
          const j = rJson(journal);
          eq([j.parentDev, j.parentIno, j.oldDirDev, j.oldDirIno, j.backupLeaf, j.nextDirDev, j.nextDirIno, j.finalLeaf], [devOf(parent), parentIno, null, null, null, devOf(sd), installed, bn(sd)]);
          be(j.expectedManifestSha256, sha(rFile(pj(sd, MF))));
          retryFault = T;
          await expect(stageCheckout(h, r, mode, sd, r.mEx())).rejects.toBe(failure);
          be(failures, 2);
          be(openedFinal, T);
          isHere(journal);
          be(inoOf(sd), installed);
          fault = F;
          rename(sd, saved);
          mk7(sd);
          w6(pj(sd, 'keep'), 'unrelated final');
          await rj(stageCheckout(h, r, mode, sd, r.mEx()), /Unrecognized or conflicting stage replacement state/);
          be(rText(pj(sd, 'keep')), 'unrelated final');
          isHere(journal);
          rmDir(sd, RM_RF);
          rename(saved, sd);
          const retried = await stageCheckout(h, r, mode, sd, r.mEx());
          be(typeof retried === 'string' ? retried : retried.stageDir, rp(sd));
          be(inoOf(sd), installed);
          be(sha(rFile(pj(sd, TGZ))), r.digests.sha256);
          be(rText(sibling), 'keep sibling');
          goneAll([journal, next, `${sd}.lock`]);
        },
      );
    }
  });

  it('retains a first-install journal and its staged directory when journal flushing fails', async () => {
    if (!IS_POSIX) return;
    const r = getRepo(),
      sd = aTmp('first-install-journal-flush'),
      parent = inoOf(dn(sd)),
      journal = `${sd}${JSFX}`,
      failure = fsError('EIO');
    let failed = F,
      next = '';
    await isolatedRelease(
      {
        fsyncSync: (fd: number) => {
          if (exists(journal) && !exists(sd) && fs.fstatSync(fd, { bigint: T }).ino.toString() === parent && !failed) {
            failed = T;
            throw failure;
          }
          return fs.fsyncSync(fd);
        },
      },
      async (h) => {
        await expect(packStage(h, r, sd, { onAfterJournalTmpWrite: (event: Opts) => (next = pj(dn(sd), event[K_NL])) })).rejects.toBe(failure);
        be(failed, T);
        isHere(journal);
        isHere(next);
        isGone(sd);
        const staged = inoOf(next);
        const retry = await packStage(h, r, sd);
        be(retry.stageDir, rp(sd));
        be(inoOf(sd), staged);
        goneAll([journal, next, `${sd}.lock`]);
      },
    );
  });

  it.each([false, true])('releases the published lock on temporary unlink failure (removed: %s)', async (removed) => {
    const r = getRepo(), sd = aTmp('lock-unlink'), lock = `${sd}.lock`, failure = fsError('EIO');
    let armed = true;
    await isolatedRelease({ unlinkSync: (p: S) => {
      if (armed && path.resolve(p).startsWith(`${lock}.tmp-`)) {
        armed = false;
        if (removed) fs.unlinkSync(p);
        throw failure;
      }
      fs.unlinkSync(p);
    } }, (h) => {
      const acquire = () => h.acquireShortStageCommitLockSync(sd, r.root);
      expect(acquire).toThrow(failure);
      isGone(lock);
      acquire()();
      isGone(lock);
    });
  });

  it.skipIf(!IS_POSIX)('retains the backup and journal until the recovered rename is durable', async () => {
    const r = getRepo(), sd = aTmp('recover-flush'), { backup } = await interruptedStage(r, 'pack', sd, H_ABK);
    await isolatedRelease({ fsyncSync: (fd: number) => {
      if (fs.existsSync(sd) && fs.fstatSync(fd).isDirectory()) throw fsError('EINVAL');
      fs.fsyncSync(fd);
    } }, (h) => th(() => h.recoverStageReplaceJournalSync(sd, r.root), /EINVAL/));
    isHere(backup);
    isHere(`${sd}${JSFX}`);
    rh.recoverStageReplaceJournalSync(sd, r.root);
    goneAll([backup, `${sd}${JSFX}`]);
  });

  it('retains a published journal and its staged directory when temporary journal unlink fails', async () => {
    for (const mode of ['pack', 'download'] as const)
      for (const existing of [F, T])
        for (const removeTmp of [F, T]) {
          const r = getRepo(),
            sd = aTmp(`${mode}-journal-unlink-${existing}-${removeTmp}`),
            journal = `${sd}${JSFX}`,
            sibling = `${sd}-unrelated`,
            failure = fsError('EIO');
          if (existing) mk7(sd);
          const original = existing ? inoOf(sd) : '';
          mk7(sibling);
          w6(pj(sibling, 'keep'), 'unrelated');
          let linked = F,
            failed = F,
            next = '',
            tmp = '';
          await isolatedRelease(
            {
              linkSync: (old: S, dest: S) => {
                const result = fs.linkSync(old, dest);
                if (path.resolve(dest) === journal) {
                  be(bn(old).startsWith(`${bn(journal)}.tmp-`), T);
                  isHere(journal);
                  linked = T;
                }
                return result;
              },
              unlinkSync: (p: S) => {
                if (linked && !failed && dn(path.resolve(p)) === dn(journal) && bn(p).startsWith(`${bn(journal)}.tmp-`)) {
                  failed = T;
                  tmp = path.resolve(p);
                  isHere(journal);
                  be(inoOf(tmp), inoOf(journal));
                  if (removeTmp) fs.unlinkSync(p);
                  throw failure;
                }
                return fs.unlinkSync(p);
              },
            },
            async (h) => {
              await expect(stageCheckout(h, r, mode, sd, r.mEx(), {
                onAfterJournalTmpWrite: (event: Opts) => (next = pj(dn(sd), event[K_NL])),
              })).rejects.toBe(failure);
              be(linked, T);
              be(failed, T);
              isHere(journal);
              isHere(next);
              isGone(`${sd}.lock`);
              if (existing) be(inoOf(sd), original);
              else isGone(sd);
              const staged = inoOf(next),
                j = rJson(journal);
              eq(lsDir(next).sort(), [MF, ...SNS].sort());
              eq([j.oldDirDev, j.oldDirIno], existing ? [devOf(sd), original] : [null, null]);
              if (existing) match(j.backupLeaf, /^\.missionspec-stage-prev-/);
              else be(j.backupLeaf, null);
              eq([j.nextDirDev, j.nextDirIno, j.finalLeaf], [devOf(next), staged, bn(sd)]);
              be(j.expectedManifestSha256, sha(rFile(pj(next, MF))));
              be(rText(pj(sibling, 'keep')), 'unrelated');
              const retry = await stageCheckout(h, r, mode, sd, r.mEx());
              be(typeof retry === 'string' ? retry : retry.stageDir, rp(sd));
              if (existing) ne(inoOf(sd), original);
              else be(inoOf(sd), staged);
              be(sha(rFile(pj(sd, TGZ))), r.digests.sha256);
              be(rText(pj(sibling, 'keep')), 'unrelated');
              goneAll([journal, next, tmp, `${sd}.lock`]);
              be(lsDir(dn(sd)).some(stageDescriptor), F);
            },
          );
        }
  });

  it('recovers an interrupted first install on every platform', async () => {
    for (const mode of ['pack', 'download'] as const) {
      const r = getRepo(),
        sd = aTmp(`${mode}-first-interrupted`),
        journal = `${sd}${JSFX}`;
      let next = '';
      await rj(stageCheckout(rh, r, mode, sd, r.mEx(), {
        skipRollback: T,
        [H_ACM]: (event: Opts) => {
          next = pj(dn(sd), event[K_NL]);
          be(event[K_BL], null);
          isHere(journal);
          die('interrupted first install');
        },
      }), /interrupted first install/);
      isGone(next);
      isHere(journal);
      const installed = inoOf(sd),
        retried = await stageCheckout(rh, r, mode, sd, r.mEx());
      be(typeof retried === 'string' ? retried : retried.stageDir, rp(sd));
      be(inoOf(sd), installed);
      goneAll([journal, next, `${sd}.lock`]);
    }
  });

  it('propagates journal deletion failures and retries without false success', async () => {
    for (const code of ['EIO', 'EACCES']) {
      const r = getRepo(),
        sd = aTmp(`journal-${code}`),
        journal = `${sd}${JSFX}`,
        failure = fsError(code);
      mk7(sd);
      const old = inoOf(sd);
      let fail = T,
        backup = '',
        attempts = 0;
      await isolatedRelease(
        {
          unlinkSync: (p: S) => {
            if (bn(p) === bn(journal) && (++attempts, fail)) throw failure;
            return fs.unlinkSync(p);
          },
        },
        async (h) => {
          await expect(
            packStage(h, r, sd, {
              [H_ACM]: (e: Opts) => {
                backup = pj(dn(sd), e[K_BL]);
                isHere(journal);
              },
            }),
          ).rejects.toBe(failure);
          goneAll([backup, `${sd}.lock`]);
          const next = inoOf(sd);
          ne(next, old);
          th(() => h.recoverStageReplaceJournalSync(sd, r.root), new RegExp(code));
          isHere(journal);
          fail = F;
          const retry = await packStage(h, r, sd);
          be(retry.stageDir, rp(sd));
          eq(retry.digests, r.digests);
          be(inoOf(sd), next);
          be(attempts, 3);
          goneAll([journal, backup, `${sd}.lock`]);
        },
      );
    }
  });

  it('accepts ENOENT and propagates parent fsync failures after retirement', async () => {
    const r = getRepo(),
      sd = aTmp('journal-absent'),
      journal = `${sd}${JSFX}`,
      parent = inoOf(dn(sd));
    mk7(sd);
    let removed = F,
      synced = F;
    await isolatedRelease(
      {
        unlinkSync: (p: S) => {
          if (bn(p) === bn(journal)) {
            fs.unlinkSync(p);
            removed = T;
            throw fsError('ENOENT');
          }
          return fs.unlinkSync(p);
        },
        fsyncSync: (fd: number) => {
          if (removed && fs.fstatSync(fd, { bigint: T }).ino.toString() === parent) synced = T;
          return fs.fsyncSync(fd);
        },
      },
      async (h) => be((await packStage(h, r, sd)).stageDir, rp(sd)),
    );
    be(removed, T);
    if (IS_POSIX) be(synced, T);
    isGone(journal);
    const before = aTmp('journal-flush'),
      old = (mk7(before), inoOf(before));
    let armed = F;
    await isolatedRelease(
      { fsyncSync: (fd: number) => { if (armed) throw fsError('EINVAL'); return fs.fsyncSync(fd); } },
      (h) => rj(packStage(h, r, before, { onAfterJournalTmpWrite: () => (armed = T) }), /EINVAL/),
    );
    be(inoOf(before), old);
    if (!IS_POSIX) {
      const windows = aTmp('windows-journal-flush');
      mk7(windows);
      await isolatedRelease(
        { fsyncSync: (fd: number) => { if (fs.fstatSync(fd).isDirectory()) throw fsError('EPERM'); return fs.fsyncSync(fd); } },
        async (h) => be((await packStage(h, r, windows)).stageDir, rp(windows)),
      );
    }
    if (!IS_POSIX) return;
    const second = aTmp('journal-fsync'),
      j2 = `${second}${JSFX}`,
      failure = fsError('EIO'),
      parent2 = inoOf(dn(second));
    mk7(second);
    let committed = F,
      failed = F;
    await isolatedRelease(
      {
        fsyncSync: (fd: number) => {
          if (committed && !exists(j2) && fs.fstatSync(fd, { bigint: T }).ino.toString() === parent2 && !failed) {
            failed = T;
            throw failure;
          }
          return fs.fsyncSync(fd);
        },
      },
      async (h) => {
        await expect(packStage(h, r, second, { [H_ACM]: () => (committed = T) })).rejects.toBe(failure);
        be(failed, T);
        isGone(j2);
        isHere(pj(second, MF));
        be(h.recoverStageReplaceJournalSync(second, r.root), null);
        be((await packStage(h, r, second)).stageDir, rp(second));
      },
    );
  });

  it('enforces manifest, tarball, bundle and aggregate boundaries before publication', async () => {
    const base = await getRepo().pack({ sd: aTmp('size-base') }),
      baseSize = fs.statSync(pj(base.stageDir, MF)).size;
    const prefix = '@msn-control/',
      nameAt = (n: number) => `${prefix}${'x'.repeat(n - prefix.length)}`;
    const eligible = (r: Repo, p: Opts) => {
      const dst = aTmp('size-download');
      be(prepDl(p.stageDir, dst, r.root, r.tagEnv, {}, r.mEx()), rp(dst));
    };
    const manifestSize = PKG.length + DL_M - baseSize,
      manifest = mkRepo({ packageName: nameAt(manifestSize) });
    const packedManifest = await manifest.pack({ sd: aTmp('manifest-cap') });
    be(fs.statSync(pj(packedManifest.stageDir, MF)).size, DL_M);
    eligible(manifest, packedManifest);
    const overManifest = mkRepo({ packageName: nameAt(manifestSize + 1) }),
      md = aTmp('manifest-over');
    await rj(overManifest.pack({ sd: md }), new RegExp(`Size>${DL_M}: ${MF}`));
    isGone(md);
    const tar = mkRepo({ tgzB: sizedTgz(DL_T) }),
      packedTar = await tar.pack({ sd: aTmp('tar-cap') });
    be(tar.tgz.byteLength, DL_T);
    eligible(tar, packedTar);
    const td = aTmp('tar-over');
    await rj(tar.pack({ sd: td, ex: packTar(tar, bCat([tar.tgz, bAlloc(1)])) }), new RegExp(`Size>${DL_T}: ${TGZ}`));
    isGone(td);
    const checksumSize = fs.statSync(pj(base.stageDir, CS)).size,
      tarSize = DL_T - baseSize - checksumSize;
    const r = mkRepo({ tgzB: sizedTgz(tarSize), bundleSize: DL_B }),
      sd = aTmp('aggregate-cap'),
      packed = await r.pack({ sd });
    be(fs.statSync(packed.qualificationBundlePath).size, DL_B);
    be(fs.statSync(packed.tarballPath).size + fs.statSync(packed.qualificationBundlePath).size + baseSize + checksumSize, DL_A);
    eligible(r, packed);
    const over = aTmp('aggregate-over');
    await rj(r.pack({ sd: over, ex: packTar(r, bCat([r.tgz, bAlloc(1)])) }), /^Size$/);
    isGone(over);
    const bundle = mkRepo({ bundleSize: DL_B + 1 }),
      bd = aTmp('bundle-over');
    await rj(bundle.pack({ sd: bd }), new RegExp(`Size>${DL_B}: ${BF}`));
    isGone(bd);
  });

  it('rejects oversized existing stages in both publication workflow commands before reading artifacts', async () => {
    const r = mkRepo(),
      cases = [
        { name: MF, sizes: [[MF, DL_M + 1]], error: new RegExp(`Size>${DL_M}: ${MF.replace(/\./g, '\\.')}`) },
        { name: CS, sizes: [[CS, DL_C + 1]], error: new RegExp(`Size>${DL_C}: ${CS.replace(/\./g, '\\.')}`) },
        { name: BF, sizes: [[BF, DL_B + 1]], error: new RegExp(`Size>${DL_B}: ${BF.replace(/\./g, '\\.')}`) },
        { name: TGZ, sizes: [[TGZ, DL_T + 1]], error: new RegExp(`Size>${DL_T}: ${TGZ.replace(/\./g, '\\.')}`) },
        { name: 'aggregate', sizes: [[TGZ, DL_T], [BF, DL_B]], error: /^Size$/ },
      ] as const;
    for (const step of ['stage-npm', 'publish-github']) {
      for (const { name, sizes, error } of cases) {
        const sd = downloadFixture(r),
          env = { ...r.tagEnv, [KSD]: sd },
          byIno = new Map([MF, ...SNS].map((n) => [inoOf(pj(sd, n)), n])),
          reads: S[] = [],
          state: Opts = {},
          real = fs.readSync;
        let fetches = 0;
        for (const [n, size] of sizes) {
          chmod(pj(sd, n), 0o600);
          fs.truncateSync(pj(sd, n), size);
        }
        await isolatedRelease(
          {
            readSync: (fd: number, ...args: any[]) => {
              const n = byIno.get(fs.fstatSync(fd, { bigint: T }).ino.toString());
              if (n) reads.push(n);
              return (real as any)(fd, ...args);
            },
          },
          async (h) =>
            await rj(
              h.runReleaseWorkflow({
                worktreeRoot: r.root,
                env,
                step,
                execFileImpl: r.mEx(state),
                fetchImpl: async () => (fetches++, new Response('', { status: 404 })),
              }),
              error,
            ),
        );
        eq([...new Set(reads)], name === MF ? [] : [MF]);
        eq([fetches, state.ghCalls ?? 0, state.pub], [0, 0, U]);
      }
    }
    const sd = r.mStg();
    chmod(pj(sd, TGZ), 0o600);
    chmod(pj(sd, BF), 0o600);
    fs.truncateSync(pj(sd, TGZ), DL_T);
    fs.truncateSync(pj(sd, BF), DL_B);
    await rj(r.sNpm({ sd }), /^Size$/);
    th(() => r.pGh({ sd }), /^Size$/);
  });

  it('checks aggregate size during recovery and checksum size before commit', async () => {
    const base = await getRepo().pack({ sd: aTmp('recovery-size-base') }),
      ms = fs.statSync(pj(base.stageDir, MF)).size,
      cs = fs.statSync(pj(base.stageDir, CS)).size;
    const r = mkRepo({ tgzB: sizedTgz(DL_T - ms - cs), bundleSize: DL_B }),
      sd = aTmp('aggregate-recovery');
    mk7(sd);
    const journal = `${sd}${JSFX}`;
    let backup = '',
      next = '';
    await rj(
      r.pack({
        sd,
        hooks: {
          skipRollback: T,
          [H_ACM]: (e: Opts) => {
            backup = pj(dn(sd), e[K_BL]);
            next = inoOf(sd);
            die('interrupted');
          },
        },
      }),
      /interrupted/,
    );
    isHere(journal);
    isHere(backup);
    const tar = pj(sd, TGZ),
      ino = inoOf(tar),
      real = fs.readSync,
      reads: S[] = [];
    rewrRo(tar, bCat([r.tgz, bAlloc(1)]));
    await isolatedRelease(
      {
        readSync: (fd: number, ...args: any[]) => {
          reads.push(fs.fstatSync(fd, { bigint: T }).ino.toString());
          return (real as any)(fd, ...args);
        },
      },
      (h) => th(() => h.recoverStageReplaceJournalSync(sd, r.root), /Unrecognized or conflicting stage replacement state/),
    );
    expect(reads).not.toContain(ino);
    rewrRo(tar, r.tgz);
    be(inoOf(sd), next);
    rh.recoverStageReplaceJournalSync(sd, r.root);
    goneAll([journal, backup]);
    const checksum = aTmp('checksum-cap');
    mk7(checksum);
    const original = inoOf(checksum),
      cj = `${checksum}${JSFX}`;
    await rj(getRepo().pack({ sd: checksum, hooks: { [H_BBK]: (e: Opts) => rewrRo(pj(dn(checksum), e[K_NL], CS), 'x'.repeat(DL_C + 1)) } }), new RegExp(`Size>${DL_C}: ${CS.replace('.', '\\.')}`));
    be(inoOf(checksum), original);
    goneAll([cj, `${checksum}.lock`]);
    await rj(getRepo().pack({ sd: checksum, hooks: { [H_ABK]: (e: Opts) => { const p = pj(dn(checksum), e[K_NL], CS); rewrRo(p, 'x'.repeat(rFile(p).length)); } } }), /Digest/);
    be(inoOf(checksum), original);
  });

  it('fails closed when hardlinks are unavailable and never replaces a concurrent journal or lock', async () => {
    const r = getRepo(),
      unavailable = Object.assign(Error('hardlinks unavailable'), { code: 'ENOTSUP' }),
      names: string[] = [];
    for (const existing of [F, T]) {
      const sd = aTmp(),
        journal = `${sd}${JSFX}`,
        lock = `${sd}.lock`;
      if (existing) mk7(sd);
      await isolatedRelease(
        {
          linkSync: (old: S, next: S) => {
            names.push(next);
            if (next.endsWith('.lock') && existing) w6(next, LKL);
            if (next.endsWith(JSFX) && existing) w6(next, 'concurrent');
            if (!existing) throw unavailable;
            return fs.linkSync(old, next);
          },
        },
        async (h) =>
          await rj(
            h.packAndStageReleaseArtifacts({
              realRoot: r.root,
              env: r.tagEnv,
              stageDir: sd,
              packageVersion: VER,
              execFileImpl: r.mEx(),
            }),
            existing ? /EEXIST|Concurrent/ : /hardlinks unavailable/,
          ),
      );
      if (existing) {
        expect(rText(lock)).toBe(LKL);
        expect(exists(journal)).toBe(F);
      } else {
        expect(exists(lock)).toBe(F);
        expect(exists(journal)).toBe(F);
      }
    }
    const sd = aTmp();
    mk7(sd);
    const journal = `${sd}${JSFX}`;
    await rj(r.pack({ sd, hooks: { onAfterJournalTmpWrite: () => w6(journal, 'concurrent') } }), /EEXIST/);
    expect(rText(journal)).toBe('concurrent');
    expect(lsDir(dn(sd)).some((n) => n.startsWith(`${bn(journal)}.tmp-`))).toBe(F);
    expect(names.some((n) => n.endsWith('.lock'))).toBe(T);
    const journalOnly = aTmp();
    mk7(journalOnly);
    const originalIno = inoOf(journalOnly);
    await isolatedRelease(
      {
        linkSync: (old: S, next: S) => {
          if (next.endsWith(JSFX)) throw unavailable;
          return fs.linkSync(old, next);
        },
      },
      async (h) =>
        await rj(
          h.packAndStageReleaseArtifacts({
            realRoot: r.root,
            env: r.tagEnv,
            stageDir: journalOnly,
            packageVersion: VER,
            execFileImpl: r.mEx(),
          }),
          /hardlinks unavailable/,
        ),
    );
    expect(inoOf(journalOnly)).toBe(originalIno);
    expect(exists(`${journalOnly}${JSFX}`)).toBe(F);
  });
});
const SD = '../../scripts',
  VQB: S = `${SD}/verify-qualification-bundle.mjs`,
  RH: S = `${SD}/release-helper.mjs`,
  pem = (type: any) => ({ type, format: 'pem' }) as const,
  pv = await import(VQB),
  {
    TRUSTED_QUALIFICATION_PUBLIC_KEY_PEM: PUB_KEY,
    createSyntheticQualificationBundle: mkSynth,
    createTestOnlyQualificationBundleVerifier: mkTestVer,
    incorporateExternalQualificationSignature: incE,
    readRegularNonSymlinkWorktreeFile: readWt,
    resolveSafeWorktreePath: wt,
    sha256Hex: sha,
    verifyQualificationBundle: verProd,
  } = pv,
  keys = generateKeyPairSync('ed25519', {
    publicKeyEncoding: pem('spki'),
    privateKeyEncoding: pem('pkcs8'),
  }),
  TPUB = keys.publicKey,
  tv = mkTestVer(TPUB),
  { loadAndVerifyBundle: loadBun, incorporateSignature: incSig, verifyBundle: verTest } = tv;
vi.resetModules();
vi.doMock(VQB, () => ({
  ...pv,
  verifyQualificationBundle: verTest,
  loadAndVerifyQualificationBundle: loadBun,
}));
const rh = await import(RH),
  {
    CANONICAL_NPM_REGISTRY: REG,
    assertExternalStagePathBoundarySync: chkBnd,
    cleanStageDirSync: clStg,
    extractTarballPackageManifestSync: tarMan,
    parseCanonicalGitHubRepoSlug: pSlug,
    parseReleaseHelperArgs: pArgs,
    prepareDownloadedStageDirSync: prepDl,
    readRegularFileBytesNoFollowSync: rdReg,
    readStageManifestSync: rdMan,
    resolveTrustedReleaseGitSync: resGit,
    runReleaseWorkflow: runWf,
    writeStageFileSync: wrStg,
  } = rh,
  {
    chmodSync: chmod,
    copyFileSync: cpFile,
    existsSync: exists,
    lstatSync: lstat,
    mkdirSync: mkDir,
    mkdtempSync: mkdTmp,
    readFileSync: rFile,
    readdirSync: lsDir,
    renameSync: rename,
    rmSync: rmDir,
    symlinkSync: symlink,
    unlinkSync: unlink,
    writeFileSync: wFile,
  } = fs,
  { basename: bn, delimiter: DELIM, dirname: dn, isAbsolute: isAbs, join: pj, sep: SEP } = path,
  { chdir: cd, cwd, env: PENV, execPath: NODE, getuid, pid: PID, platform: PLAT } = process,
  { entries: oEnt, fromEntries: fromEnt, keys: oKeys } = Object,
  U = undefined,
  T = true,
  F = false,
  bufOf = Buffer.from,
  bAlloc = Buffer.alloc,
  bCat = Buffer.concat,
  rp = fs.realpathSync.native,
  jstr = JSON.stringify,
  clone = structuredClone,
  PX = PLAT !== 'win32',
  NON_ROOT = PX && getuid?.() !== 0,
  sp = (s: S) => s.split(' '),
  die = (m = 'x'): never => {
    throw Error(m);
  },
  tryQ = (f: () => void) => {
    try {
      f();
    } catch {
      /**/
    }
  },
  asEx = (fn: (b: S, a: S[], o?: any) => any) => fn as ExecFn,
  rText = (p: S) => rFile(p, 'utf8'),
  rJson = (p: S) => JSON.parse(rText(p)),
  toEnv = (ks: S[], v: S) => fromEnt(ks.map((k) => [k, v])),
  modeOf = (p: S) => lstat(p).mode & 0o7777,
  bStat = (p: S) => lstat(p, { bigint: T }),
  inoOf = (p: S) => `${bStat(p).ino}`,
  devOf = (p: S) => `${bStat(p).dev}`,
  isGitBin = (b: S) => b === 'git' || (isAbs(b) && /^git(?:\.exe)?$/i.test(bn(b))),
  argAfter = (a: S[], f: S) => a[a.indexOf(f) + 1] ?? '',
  PIPE = { stdio: 'pipe' } as const,
  M700 = { mode: 0o700 },
  M600 = { mode: 0o600 },
  M444 = { mode: 0o444 },
  REC = { recursive: T },
  RM_RF = { recursive: T, force: T } as const,
  mk7 = (p: S) => mkDir(p, M700),
  w6 = (p: S, c: S | Buffer) => wFile(p, c, M600),
  w4 = (p: S, c: S | Buffer) => wFile(p, c, M444),
  qa = (x: any) => x.qualificationAttestation,
  rewrRo = (p: S, c: S | Buffer) => (chmod(p, 0o600), w4(p, c)),
  [KC, KB, KS, KR, KRT, KRN, KIT, KSD, KWT, K_PT, K_PJ]: any = sp(
    'CANDIDATE_COMMIT_SHA TRUSTED_PROTECTED_BASE_SHA GITHUB_SHA GITHUB_REPOSITORY GITHUB_REF_TYPE GITHUB_REF_NAME INPUT_RELEASE_TAG RELEASE_STAGE_DIR RELEASE_WORKTREE_ROOT packageTarballSha256 packageJsonSha256',
  ),
  [K_UC, K_GC, K_PD, K_ST, K_SN, K_UN, K_GN, K_JL, K_BL, K_NL, K_FD, KSG, K_SPD]: any = sp(
    '--userconfig --globalconfig --pack-destination --step snapshotDir userNpmrcPath globalNpmrcPath journalLeaf backupLeaf nextLeaf finalDir stageDir snapshotParentDir',
  ),
  OCT = 'application/octet-stream',
  VER = '0.1.0',
  TAG = `v${VER}`,
  PV = { packageVersion: VER },
  GT = { GH_TOKEN: 'tok' },
  PJ = 'package.json',
  MF = 'release-stage-manifest.json',
  KO = 'owner.json',
  MP = '.missionspec-stage-',
  JSFX = '.replace-journal.json',
  UP_PFX = 'https://uploads.github.com/',
  DP = '/dev/missionspec-empty-',
  DG = `${DP}global-npmrc`,
  DH = `${DP}gh-config`,
  EVIL = 'https://evil.ex',
  V_EX = 'verified-existing',
  S_PB = 'staged-publish',
  ghRes = (action: S) => ({ action, tag: TAG }),
  [H_BBK, H_ABK, H_ACM]: any = sp('onBeforeStageBackupRename onAfterStageBackupRename onAfterStageCommitRename'),
  DIR_RE = /Stage directory identity changed/i,
  PAR_RE = /Stage parent directory identity changed/i,
  UB_RE = /Refusing to clean unbound directory/i,
  EMP_RE = /must be absent or empty/i,
  CNT_RE = /Concurrent release staging lock is already held/,
  be = <X>(a: X, b: X) => expect(a).toBe(b),
  ne = (a: unknown, b: unknown) => expect(a).not.toBe(b),
  eq = (a: unknown, b: unknown) => expect(a).toEqual(b),
  ok = (v: unknown) => expect(v).toBeTruthy(),
  hasArgs = (a: S[] | undefined, sub: S[]) => expect(a).toEqual(expect.arrayContaining(sub)),
  noKeys = (o: Opts | undefined, ks: S[]) => ks.forEach((k) => be(o?.[k], U)),
  isHere = (p: S) => be(exists(p), T),
  isGone = (p: S) => be(exists(p), F),
  goneAll = (ps: S[]) => ps.forEach(isGone),
  match = (s: S, re: RegExp) => expect(s).toMatch(re),
  th = (fn: () => unknown, re?: RegExp) => expect(fn).toThrow(re),
  rj = (p: Promise<unknown>, re?: RegExp) => expect(p).rejects.toThrow(re),
  chkCwd = (c: S) => be(cwd(), c),
  mFetch =
    (b: S, status = 200): any =>
    async () =>
      new Response(b, { status }),
  chkWinLk = (p: S) => !PX && th(() => rename(p, `${p}-mv`), /EPERM|EACCES/i),
  tamper = (d: S, ns: readonly S[]) => (rmDir(d, RM_RF), mk7(d), ns.forEach((n) => wFile(pj(d, n), 'TAMPERED'))),
  mkTgz = (es: TarSpec[], gzipOptions?: { level: number }) => {
    const bs: Buffer[] = [],
      oct = (n: number, w: number) => n.toString(8).padStart(w, '0');
    for (const [n, c, t = '0'] of es) {
      const d = bufOf(c),
        h = bAlloc(512);
      h.write(n, 0, 100);
      h.write(`0000644\0${'0000000\0'.repeat(2)}${oct(d.length, 11)}\0${'0'.repeat(11)}\0        ${t}`, 100, 57);
      h.write('ustar\x0000', 257, 8);
      h.write(
        `${oct(
          h.reduce((s, b) => s + b, 0),
          6,
        )}\0 `,
        148,
        8,
      );
      bs.push(h, d, bAlloc((512 - (d.length % 512)) % 512));
    }
    return gzipSync(bCat([...bs, bAlloc(1024)]), gzipOptions);
  },
  pax = (k: S, v: S) => {
    const s = ` ${k}=${v}\n`,
      n = Buffer.byteLength(s);
    let l = n + `${n}`.length;
    while (`${l}`.length + n !== l) l = `${l}`.length + n;
    return `${l}${s}`;
  },
  PKG = '@msn-control/missionspec',
  QD = 'docs/qualification',
  BF = 'v1-qualification-bundle.json',
  BREL = `${QD}/${BF}`,
  HREL = 'scripts/run-qualification.mjs',
  SLUG = 'voyager163/missionspec',
  ORIGIN = `https://github.com/${SLUG}.git`,
  PKG_URL = `git+${ORIGIN}`,
  TP = `package/${PJ}`,
  TGZ = `msn-control-missionspec-${VER}.tgz`,
  CS = `${TGZ}.sha256`,
  BP = { name: PKG, version: VER, repository: { type: 'git', url: PKG_URL } },
  BJ = `${jstr(BP)}\n`,
  H_SRC = '// stub\n',
  H_SHA = sha(H_SRC),
  H_OPT = { expectedHarnessScriptSha256: H_SHA },
  BT = mkTgz([[TP, BJ]]),
  TMP = rp(tmpdir()),
  f404 = mFetch('', 404),
  SYS_GIT = resGit().gitBin,
  gitEnv = (): NodeJS.ProcessEnv => rh.createSanitizedReleaseGitEnv(),
  gitIn = (d: S, ...a: S[]) => exSync(SYS_GIT, a, { cwd: d, env: gitEnv(), encoding: 'utf8', ...PIPE }).trim(),
  gitHead = (d: S) => gitIn(d, 'rev-parse', 'HEAD'),
  gitRem = (d: S, ...a: S[]) => gitIn(d, 'remote', ...a),
  co = (d: S, ...a: S[]) => gitIn(d, 'checkout', ...a),
  tryGit = (d: S, ...a: S[]) => {
    try {
      return gitIn(d, ...a);
    } catch {
      return '';
    }
  },
  repoTop = rp(gitIn(dn(fileURLToPath(import.meta.url)), 'rev-parse', '--show-toplevel')),
  findDead = (s = 450_000) => {
    for (let p = s; ; p += 7919)
      try {
        process.kill(p, 0);
      } catch (e: any) {
        if (e?.code === 'ESRCH') return p;
      }
  },
  DP1 = findDead(),
  DP2 = findDead(DP1 + 7919),
  mkLk = (pid: number) => `${jstr({ pid, createdAt: 1 })}\n`,
  LKD = mkLk(DP1),
  LK9 = mkLk(DP2),
  LKL = mkLk(PID),
  NM_CLI = 'node_modules/npm/bin/npm-cli.js',
  NPM_CLI = [dn(NODE), ...(PENV.PATH ?? '').split(DELIM)]
    .flatMap((d) => {
      const p = [pj(d, NM_CLI), pj(d, `../lib/${NM_CLI}`)];
      tryQ(() => p.unshift(pj(dn(rp(pj(d, 'npm'))), 'npm-cli.js')));
      return p;
    })
    .find(exists)!,
  cFile = (d: S, rel: S, c: S, m: S) => (wFile(wt(d, rel), c), gitIn(d, 'add', rel), gitIn(d, 'commit', '-m', m), gitHead(d)),
  mkUnsig = (ov: Opts = {}) => {
    const { isSyntheticSelfTest: _s, qualificationAttestation: _q, ...b } = JSON.parse(jstr(mkSynth()).replace(/([0-9a-f])\1{39,}/g, (m) => sha(m).slice(0, m.length)));
    return {
      ...b,
      [K_PT]: sha(BT),
      sourceWorktreeId: '11111111-2222-4333-8444-555555555555',
      headOid: sha('h').slice(0, 40),
      [K_PJ]: sha(BJ),
      ...ov,
    };
  },
  mkReq = (b = UNSIG) => pv.createUnsignedQualificationSigningRequest(b, { harnessScriptSha256: H_SHA }),
  sigReq = (r: any) => sign(null, bufOf(pv.canonicalizeJcs(qa(r))), keys.privateKey).toString('base64'),
  UNSIG = mkUnsig(),
  REQ = mkReq(),
  SIG = sigReq(REQ),
  mkSigned = (ov?: Opts) => {
    const r = mkReq(mkUnsig(ov));
    return incSig(r, sigReq(r), H_OPT);
  },
  SIGNED = incSig(REQ, SIG, H_OPT);
let seq = 0,
  curR: S | null = null;
const tRoots: TmpRoot[] = [],
  sRoots: TmpRoot[] = [],
  aRoot = (ls: TmpRoot[], pfx = 'ms-rh-t-') => {
    const d = rp(mkdTmp(pj(TMP, pfx)));
    if (PX) chmod(d, 0o700);
    const s = bStat(d);
    ls.push([d, `${s.dev}`, `${s.ino}`]);
    return d;
  },
  tRoot = () => curR ?? (curR = aRoot(tRoots)),
  aTmp = (p = 'm') => pj(tRoot(), `${p}-${++seq}`),
  mkTmp = (p = 'm', mode = 0o700) => {
    const d = aTmp(p);
    mkDir(d, { recursive: T, mode });
    return d;
  },
  swapDir = (p: S) => {
    const o = `${p}-o`;
    rename(p, o);
    mk7(p);
    return () => (rmDir(p, RM_RF), rename(o, p));
  },
  rTree = (p: S) =>
    tryQ(() => {
      const s = bStat(p);
      if (s.isSymbolicLink() || (PX && getuid && Number(s.uid) !== getuid())) return;
      if (s.isDirectory()) {
        chmod(p, 0o700);
        for (const n of lsDir(p)) rTree(pj(p, n));
      } else if (s.isFile()) chmod(p, 0o600);
    }),
  cRoots = (ls: TmpRoot[]) => {
    for (const [p, dv, io] of ls.splice(0))
      tryQ(() => {
        const okR = () => {
          const s = bStat(p);
          return !s.isSymbolicLink() && s.isDirectory() && `${s.dev}` === dv && `${s.ino}` === io;
        };
        if (okR()) {
          rTree(p);
          if (okR()) rmDir(p, RM_RF);
        }
      });
  };
afterEach(() => {
  curR = null;
  cRoots(tRoots);
});
afterAll(() => cRoots(sRoots));
const GIT_CFG = '\n[core]\nhooksPath=.git/h\n[commit]\ngpgsign=false\n[user]\nemail=t@e.co\nname=T\n',
  SNS = [TGZ, CS, BF] as const,
  [DL_M, DL_C, DL_B, DL_T, DL_A] = [65536, 4096, 4 * 1024 * 1024, 32 * 1024 * 1024, 36 * 1024 * 1024] as const,
  padBundle = (raw: S, size?: number) => (size === U ? raw : `${raw}${' '.repeat(size - Buffer.byteLength(raw))}`),
  sizedTgz = (size: number) => {
    const gz = mkTgz(
      [
        [TP, BJ],
        ['package/padding', bAlloc(size - 8192)],
      ],
      { level: 0 },
    );
    const extra = bAlloc(size - gz.byteLength);
    // Gzip's optional extra field pads a valid tarball without changing its contents.
    extra.writeUInt16LE(extra.byteLength - 2);
    const header = Buffer.from(gz.subarray(0, 10));
    header.writeUInt8(header.readUInt8(3) | 4, 3);
    return bCat([header, extra, gz.subarray(10)]);
  },
  packTar = (r: Repo, tgz: Buffer) => {
    const ex = r.mEx();
    return asEx((b, a, o) => {
      if (isNpm(b, a) && npmArgs(b, a)[0] === 'pack') {
        wFile(pj(argAfter(npmArgs(b, a), K_PD), TGZ), tgz);
        return jstr([{ filename: TGZ }]);
      }
      return ex(b, a, o);
    });
  },
  mkRepo = (o?: Opts) => {
    const root = aRoot(o?.shared ? sRoots : tRoots, 'mr-'),
      pkg: Opts = {
        name: o?.packageName ?? PKG,
        version: VER,
        repository: o && 'repository' in o ? o.repository : BP.repository,
        ...(o?.bin ? { bin: o.bin } : {}),
        ...(o?.publishConfig ? { publishConfig: o.publishConfig } : {}),
      },
      pkgJson = `${jstr(pkg)}\n`,
      pkgSha = sha(pkgJson),
      tgz = bufOf(o?.tgzB ?? (pkg.name === PKG ? BT : mkTgz([[TP, `${jstr({ ...BP, name: pkg.name })}\n`]]))),
      digests = rh.computeArtifactDigests(tgz),
      cs = rh.formatSha256ChecksumLine(digests.sha256, TGZ);
    for (const d of sp('scripts docs/qualification .git/h')) mkDir(wt(root, d), REC);
    wFile(wt(root, HREL), H_SRC);
    wFile(wt(root, PJ), pkgJson);
    gitIn(root, 'init');
    fs.appendFileSync(wt(root, '.git/config'), GIT_CFG);
    gitIn(root, 'add', '.');
    gitIn(root, 'commit', '-m', 'q');
    const baseC = gitHead(root),
      bp = wt(root, BREL);
    wFile(bp, padBundle(`${jstr(mkSigned({ [K_PT]: digests.sha256, headOid: baseC, [K_PJ]: pkgSha, packageName: pkg.name, ...(o?.preB?.({ root, baseCommit: baseC, pkgSha }) ?? {}), ...o?.bPat }))}\n`, o?.bundleSize));
    for (const a of [sp('add .'), ['commit', '-m', TAG], ['tag', TAG], sp(`remote add origin ${ORIGIN}`)]) gitIn(root, ...a);
    const head = gitHead(root),
      tagEnv = { [KRT]: 'tag', [KRN]: TAG, [KS]: head },
      mStg = () => {
        const sd = mkTmp('s'),
          bs = [tgz, cs, rFile(bp)];
        SNS.forEach((n, i) => w4(pj(sd, n), bs[i]!));
        return sd;
      },
      mEx = (st: Opts = {}): ExecFn =>
        asEx((bin, args, opt) => {
          if (isNpm(bin, args))
            return ((args = npmArgs(bin, args)), args[0] === 'pack' ? ((st.packArgs = args), (st.packEnv = opt?.env), wFile(pj(argAfter(args, K_PD), TGZ), tgz), jstr([{ filename: TGZ }])) : ((st.pub = { args, ...opt }), ''));
          if (isGh(bin)) {
            st.ghCalls = -~st.ghCalls;
            const inB = opt?.input !== U ? bufOf(opt.input) : U;
            (st.ghLog ??= []).push({ args: [...args], ...opt, input: inB });
            st.ghOk ??= T;
            st.ghDr ??= F;
            st.ghAs ??= !st.ghOk ? [] : SNS.map((name, i) => ({ id: i + 1, name, bytes: [tgz, bufOf(cs), rFile(bp)][i]! }));
            const c = args[1] ?? '',
              meth = argAfter(args, '--method') || 'GET',
              s = st.remSha ?? head,
              ao = st.tagObj,
              cObj = { type: 'commit', sha: s },
              api = `repos/${SLUG}`,
              relP = `${api}/releases`,
              e404 = () => die('404'),
              relObj = () => ({ id: 42, tag_name: TAG, draft: !!st.ghDr, assets: st.ghAs });
            if (args[0] === 'api') {
              const upUrl = args.find((a) => a.startsWith(UP_PFX));
              if (upUrl) {
                be(meth, 'POST');
                be(argAfter(args, '--input'), '-');
                ok(inB);
                hasArgs(args, ['-H', `Content-Type: ${OCT}`, '-H', `Content-Length: ${inB!.length}`]);
                const u = new URL(upUrl),
                  name = u.searchParams.get('name')!,
                  id = st.ghNextId ?? 201;
                st.ghNextId = id + 1;
                be(u.pathname, `/${relP}/42/assets`);
                if (st.failUp === name) {
                  if (st.retainStarter) st.ghAs.push({ id, name, state: 'starter', size: 0 });
                  die(`upload failed: ${name}`);
                }
                (st.ghUp ??= []).push({ name, input: inB! });
                st.ghAs.push({ id, name, bytes: inB! });
                st.onUp?.(st);
                return jstr({ id, name, state: 'uploaded' });
              }
              const ep = args.find((a) => a.startsWith(`${api}/`)) ?? c,
                am = ep.startsWith(`${relP}/assets/`) ? Number(ep.slice(relP.length + 8)) : 0;
              if (am) {
                const hit = st.ghAs.find((a: Opts) => a.id === am);
                if (meth === 'DELETE') {
                  if (!hit) return e404();
                  if (st.failDelete === am) die('403');
                  (st.ghDel ??= []).push(am);
                  st.ghAs = st.ghAs.filter((a: Opts) => a.id !== am);
                  return '';
                }
                hasArgs(args, ['-H', `Accept: ${OCT}`]);
                return hit ? (st.proc ? st.proc(hit.bytes, opt) : bufOf(hit.bytes)) : e404();
              }
              return jstr(
                ep === `${api}/git/ref/tags/${TAG}`
                  ? { ref: `refs/tags/${TAG}`, object: ao ? { type: 'tag', sha: ao } : cObj }
                  : ao && ep === `${api}/git/tags/${ao}`
                    ? { sha: ao, object: cObj }
                    : ep === `${relP}/tags/${TAG}`
                      ? !st.ghOk || st.ghDr
                        ? e404()
                        : relObj()
                      : ep === `${relP}?per_page=100`
                        ? (st.ghLs ?? (st.ghOk ? [relObj()] : []))
                        : ep === `${relP}/42`
                          ? !st.ghOk
                            ? e404()
                            : (meth === 'PATCH' && (hasArgs(args, ['-F', 'draft=false']), (st.ghDr = F), (st.ghPt = -~st.ghPt)), relObj())
                          : die(ep),
              );
            }
            if (args[0] === 'release' && c === 'create') {
              hasArgs(args, sp('--draft --verify-tag'));
              be(
                args.some((a) => /\.(?:tgz|sha256|json)$/.test(a)),
                F,
              );
              st.ghOk = T;
              st.ghDr = T;
              st.ghCr = -~st.ghCr;
              return '';
            }
            return die(args.join(' '));
          }
          const isGit = isGitBin(bin);
          if (isGit) be(isAbs(bin), T);
          (st.gitLog ??= []).push({ bin, args: [...args], pathEnv: opt?.env?.PATH ?? '' });
          const d = opt?.cwd ?? root,
            env = (opt?.env ?? gitEnv()) as NodeJS.ProcessEnv,
            run = (a: S[]) => exSync(bin, a, { ...opt, cwd: d, env });
          return isGit && args[0] === 'ls-remote' && args[2] === 'origin' && tryGit(d, ...sp('remote get-url origin')).includes(SLUG) ? run(['ls-remote', args[1] ?? '', root, ...args.slice(3)]) : run(args);
        }),
      wEx = (x: Opts = {}) => ({
        ...(x.sd ? { [KSG]: x.sd } : {}),
        execFileImpl: x.ex ?? mEx(),
        ...x,
      }),
      bEx = (x?: Opts) => ({ realRoot: root, env: tagEnv, ...wEx(x) }),
      sOpts = (x: Opts = {}) => ({ [KSG]: x.sd ?? mStg(), filename: TGZ, digests, ...bEx(x) });
    return {
      root,
      packageName: pkg.name,
      tgz,
      digests,
      cs,
      head,
      tagEnv,
      mStg,
      mEx,
      pack: (x?: Opts) => rh.packAndStageReleaseArtifacts({ ...PV, ...bEx(x) }),
      sNpm: (x?: Opts) => rh.stagePublishNpmPackage({ packageName: pkg.name, ...PV, fetchImpl: f404, ...sOpts(x) }),
      pGh: (x?: Opts) => rh.publishGitHubRelease({ expectedTag: TAG, ...sOpts(x) }),
      vt: (x?: Opts) => rh.verifyReleaseTagAndCommit(bEx(x)),
      snap: <X>(x: Opts, cb: (s: any) => X) => rh.withImmutablePublicationSnapshot({ ...sOpts(x), ...PV }, cb),
      wf: (step: S, env: Opts = tagEnv, x?: Opts) => runWf({ worktreeRoot: root, env, step, ...wEx(x) }),
    };
  };
type Repo = ReturnType<typeof mkRepo>;
let shared: Repo | null = null;
const getRepo = () => (shared ??= mkRepo({ shared: T })),
  rejAll = async (r: Repo, re: RegExp) => {
    th(() => r.vt(), re);
    await rj(r.pack(), re);
    await rj(r.sNpm(), re);
  },
  chkUnb = (d: S) => {
    const f = pj(d, 'k.txt');
    wFile(f, 'ok');
    th(() => clStg(d), UB_RE);
    be(rText(f), 'ok');
  },
  chkSwp = (d: S) => {
    const u = swapDir(d),
      f = pj(d, 'k.txt');
    w4(f, 'ok');
    th(() => clStg(d), DIR_RE);
    be(rText(f), 'ok');
    u();
  },
  chkReg = (d: S, u: S, g: S, x: S[] = []) =>
    be(
      exSync(NODE, [NPM_CLI, 'config', 'get', 'registry', ...x, K_UC, u, K_GC, g], {
        cwd: d,
        env: { ...gitEnv(), npm_config_userconfig: u, npm_config_globalconfig: g },
        encoding: 'utf8',
      }).trim(),
      `${REG}/`,
    ),
  getCap = (u: S, m = 'GET') =>
    JSON.parse(
      exSync(NODE, ['-e', 'fetch(process.argv[1],{method:process.argv[2]}).then(async r=>console.log(JSON.stringify([r.status,r.headers.get("content-type"),Buffer.from(await r.arrayBuffer()).toString("base64")])))', u, m], {
        encoding: 'utf8',
        ...PIPE,
      }),
    );
describe('release-helper', { timeout: 120000 }, () => {
  it('trust anchor & bundle', () => {
    const KPK = 'publicKeyPem',
      sy = mkSynth(),
      st0 = clone(sy),
      badR = clone(REQ),
      { root } = getRepo(),
      bp = wt(root, BREL),
      bp0 = rFile(bp),
      cwd0 = cwd(),
      badS = clone(SIGNED);
    be(PUB_KEY, '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA3LWTmF6ZEPCe9rismFxn0LnUuaKT3beiz60jTzSrlwg=\n-----END PUBLIC KEY-----\n');
    for (const k of ['', PUB_KEY, PUB_KEY.trim()]) th(() => mkTestVer(k), /production operator trust anchor/);
    delete st0.isSyntheticSelfTest;
    be(sy.isSyntheticSelfTest, T);
    be(verProd(sy, { allowSynthetic: T }).valid, T);
    for (const b of [sy, st0]) for (const o of [U, { allowSynthetic: F }, { requireProductionAttestation: T }]) be(verProd(b, o).valid, F);
    noKeys(pv, sp('computeQualificationAttestation signQualificationBundle'));
    eq(pv.verifyQualificationPayload(clone(UNSIG)), {
      valid: T,
      errors: [],
      payloadSha256: qa(REQ).payloadSha256,
    });
    be(qa(REQ).signatureBase64, U);
    qa(badR)[K_PT] = '12'.repeat(32);
    qa(badS).signatureBase64 = `${'A'.repeat(86)}==`;
    for (const [fn, re] of [
      [() => incE(REQ, { invalid: T }), /signatureBase64/i],
      [() => incSig(badR, SIG), /does not match/i],
      [() => incE(REQ, SIG), /signature verification failed/i],
      [() => pv.loadAndVerifyQualificationBundle(root, U, { [KPK]: TPUB }), /trusted operator key/],
    ] as const)
      th(fn, re);
    [() => readWt(root, PJ, QD), () => loadBun(root, PJ), () => loadBun(root, `../${PJ}`)].forEach((f) => th(f));
    be(verProd(SIGNED, { ...H_OPT, [KPK]: TPUB, trustedPublicKeyPem: TPUB }).valid, F);
    eq(verTest(SIGNED, H_OPT), { valid: T, errors: [] });
    const { verification: vr, bundle: bn0 } = loadBun(root),
      att = qa(bn0);
    eq([vr.valid, att.interactiveTerminalVerified, att[KPK]], [T, T, TPUB]);
    match(att.attestationDigest, /^[0-9a-f]{64}$/);
    for (const [rel, pfx] of [
      [PJ, U],
      [BREL, QD],
    ] as const) {
      const x = readWt(root, rel, pfx);
      chkCwd(cwd0);
      be('resolvedPath' in x, F);
      be(x.sha256, sha(x.bytes));
    }
    if (PX) {
      const qd = wt(root, QD),
        mv = aTmp('mv'),
        spy = vi.spyOn(process, 'chdir').mockImplementation(((d: S) => {
          cd(d);
          if (d === cwd0 && !exists(mv)) {
            rename(qd, mv);
            mkDir(qd, REC);
            wFile(pj(qd, BF), '{}');
          }
        }) as any);
      try {
        th(() => readWt(root, BREL, QD), /path changed/i);
        chkCwd(cwd0);
      } finally {
        spy.mockRestore();
        rmDir(qd, RM_RF);
        if (exists(mv)) rename(mv, qd);
      }
    }
    try {
      for (const [raw, re] of [
        [`${jstr(st0)}\n`, U],
        [`${jstr(badS)}\n`, /signature/i],
        ['{"a":1,"a":1}', U],
      ] as const) {
        wFile(bp, raw);
        th(() => loadBun(root), re);
      }
    } finally {
      wFile(bp, bp0);
    }
  });
  it('boundaries & manifest', async () => {
    const r = getRepo(),
      dot = wt(r.root, '..stage'),
      dang = `${QD}/d.json`,
      ext = mkTmp('f2'),
      vd = pj(ext, 'vd'),
      sym = pj(ext, 'sym'),
      vf = pj(ext, 'v'),
      sc = pj(ext, 'c'),
      md = pj(ext, 'm');
    be(wt(r.root, `${QD}/a.json`, QD), pj(r.root, `${QD}/a.json`));
    mkDir(vd, { mode: 0o755 });
    symlink(vd, sym);
    symlink('/out', pj(r.root, dang));
    try {
      for (const [fn, re] of [
        [() => wt(r.root, dang, QD), /Symlink/i],
        [() => readWt(r.root, dang, QD), /Symlink/i],
        [() => chkBnd(dot, r.root), /inside worktree/i],
        [() => chkBnd(sym, r.root), /symlink/i],
        [() => rh.assertPrivateExternalDirSync(sym, r.root), /symlink/i],
      ] as const)
        th(fn, re);
    } finally {
      unlink(pj(r.root, dang));
    }
    await rj(r.pack({ sd: dot }), /inside worktree/i);
    isGone(dot);
    w4(vf, 'x');
    await r.pack({ sd: sc });
    symlink(vf, pj(sc, 'l'));
    clStg(sc);
    isGone(sc);
    isHere(vf);
    mk7(md);
    be((await r.pack({ sd: md }))[KSG], rp(md));
    const m = rdMan(md, r.root);
    eq(oKeys(m).sort(), sp('checksumFilename digests expectedTag filename githubRepo headCommit packageName packageVersion qualificationBundleSha256 schemaVersion'));
    rewrRo(pj(md, MF), `${jstr({ ...m, [KSG]: '/tmp/e' })}\n`);
    th(() => rdMan(md, r.root), /unexpected key "stageDir"/i);
  });
  it('F-004/F-005: pinned stage', async () => {
    const r = getRepo(),
      cwd0 = cwd(),
      wtP = wt(r.root, 'pw'),
      extU = mkTmp('u'),
      notes = mkTmp('n'),
      pDir = pj(mkTmp('f5'), 'p'),
      pAt = async (n: S) => (await r.pack({ sd: pj(pDir, n) }))[KSG];
    mk7(wtP);
    try {
      chkUnb(wtP);
    } finally {
      rmDir(wtP, RM_RF);
    }
    chkUnb(extU);
    wFile(pj(notes, 'n'), 'n');
    await rj(r.pack({ sd: notes }), EMP_RE);
    be(rText(pj(notes, 'n')), 'n');
    th(() => wrStg(extU, 'e', 'x'), /Refusing unbound stage directory/i);
    for (const failP of [T, F]) {
      const box = mkTmp('f8'),
        spD = pj(box, 'p');
      mk7(spD);
      let s1 = '';
      await rj(
        r.pack({
          sd: pj(spD, 'o'),
          ex: asEx((b, a, o) => {
            if (isNpm(b, a) && npmArgs(b, a)[0] === 'pack') {
              const lf = lsDir(spD).find((x) => x.startsWith(MP))!;
              rename(spD, pj(box, 'o'));
              mkDir(pj(spD, lf, 's'), { ...REC, ...M700 });
              s1 = pj(spD, lf, 's/b');
              w4(s1, 'r');
              if (failP) die();
            }
            return r.mEx()(b, a, o);
          }),
        }),
        PAR_RE,
      );
      chkCwd(cwd0);
      be(rText(s1), 'r');
    }
    mk7(pDir);
    const sd = await pAt('s'),
      undo = (chkSwp(sd), swapDir(sd));
    for (const fn of [() => wrStg(sd, 'x', 'p'), () => rdReg(sd, TGZ)]) th(fn, DIR_RE);
    undo();
    mkDir(pj(sd, 'n/d'), { ...REC, ...M700 });
    w4(pj(sd, 'n/d/r'), 'ro');
    clStg(sd);
    isGone(sd);
    const p3 = await pAt('s3'),
      p4 = await pAt('s2');
    rmDir(p3, RM_RF);
    clStg(p3);
    swapDir(pDir);
    mk7(p4);
    th(() => wrStg(p4, 'y', 'p'), PAR_RE);
    th(() => clStg(p4), PAR_RE);
    chkCwd(cwd0);
  });
  it('F-007: trusted Git & env', async () => {
    const r = getRepo(),
      st: Opts = {},
      ks = sp('GH_TOKEN GITHUB_TOKEN NODE_AUTH_TOKEN NPM_TOKEN ACTIONS_ID_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL'),
      p = await r.pack({
        sd: aTmp(),
        ex: r.mEx(st),
        env: { ...r.tagEnv, ...toEnv(ks, 'https://s.ex') },
      }),
      og = pj(mkTmp('og'), '.git'),
      gRe = /Git worktree boundary mismatch/i,
      mk = wt(r.root, '.git/commondir'),
      GK = sp('GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY'),
      [GD, GW, GI, GO]: any = GK,
      decD = mkTmp('decoy', 0o755),
      pwn = pj(mkTmp('pw'), 'hit'),
      cwd0 = cwd(),
      decN = PX ? ['git'] : sp('git git.cmd git.exe'),
      badP = ['.', r.root, decD];
    expect(st.packArgs).toContain('--ignore-scripts');
    noKeys(st.packEnv, ks);
    isGone(wt(r.root, 'release-dist'));
    be(gitIn(r.root, 'status', '--porcelain'), '');
    eq([p.digests, rText(p.checksumPath)], [r.digests, r.cs]);
    mk7(og);
    vi.stubEnv(GD, og);
    vi.stubEnv(GW, TMP);
    try {
      const s = rh.createSanitizedReleaseGitEnv({ ...PENV, [GI]: '/i', [GO]: '/o' }, r.root);
      noKeys(s, GK);
      eq([s.GIT_CONFIG_NOSYSTEM, r.vt({ env: { ...r.tagEnv, [GD]: og, [GW]: TMP } }).headCommit], ['1', r.head]);
    } finally {
      vi.unstubAllEnvs();
    }
    th(() => r.vt({ realRoot: wt(r.root, 'scripts') }), gRe);
    wFile(mk, '..\n');
    try {
      th(() => r.vt(), gRe);
    } finally {
      unlink(mk);
    }
    th(
      () =>
        r.vt({
          ex: asEx((b, a, o) => (isGitBin(b) && a[0] === 'rev-parse' && a[1] === '--git-common-dir' ? `${og}\n` : r.mEx()(b, a, o))),
        }),
      gRe,
    );
    try {
      gitRem(r.root, 'set-url', 'origin', 'https://github.com/x/y.git');
      th(() => r.vt(), /Origin remote URL/i);
      gitRem(r.root, 'remove', 'origin');
      th(() => r.vt());
    } finally {
      tryGit(r.root, ...sp('remote remove origin'));
      gitRem(r.root, 'add', 'origin', ORIGIN);
    }
    [decD, r.root].forEach((d) => decN.forEach((n) => wFile(pj(d, n), n.endsWith('.cmd') ? `@echo x>"${pwn}"\r\n@exit /b 99\r\n` : `#!/bin/sh\necho x>"${pwn}"\nexit 99\n`, { mode: 0o755 })));
    try {
      th(() => resGit(r.root, { PATH: badP.join(DELIM) }), /Unable to locate trusted system Git executable/);
      const dEnv = { ...r.tagEnv, ...GT, PATH: [...badP, PENV.PATH ?? ''].join(DELIM) },
        { gitBin, safePath } = resGit(r.root, dEnv),
        ps = safePath.split(DELIM),
        gSt: Opts = { ghOk: F },
        gx = r.mEx(gSt),
        dO = { env: dEnv, ex: gx };
      be(isAbs(gitBin) && gitBin === SYS_GIT, T);
      be(
        ps.every((x: S) => isAbs(x) && x !== r.root && x !== decD && !x.startsWith(`${TMP}${SEP}`)),
        T,
      );
      cd(r.root);
      r.vt(dO);
      const dS = { sd: (await r.pack({ sd: aTmp('dp'), ...dO }))[KSG], ...dO };
      await r.sNpm(dS);
      r.pGh(dS);
      ok(gSt.gitLog?.length >= 10);
      be(
        gSt.gitLog.every((c: Opts) => c.bin === gitBin && c.pathEnv === safePath),
        T,
      );
      isGone(pwn);
    } finally {
      cd(cwd0);
      decN.forEach((n) => rmDir(pj(r.root, n), { force: T }));
    }
  });
  it('Worker tarball server', async () => {
    const r = getRepo(),
      np = wt(r.root, '.npmrc'),
      rRe = /registry/i,
      wNpm = (fn: () => void) => {
        try {
          fn();
        } finally {
          tryQ(() => chmod(np, 0o600));
          rmDir(np, RM_RF);
        }
      },
      npmSd = r.mStg(),
      npmSt: Opts = {};
    th(() => rh.assertCanonicalNpmRegistryUrl(EVIL, 'test'));
    for (const [c, re] of [
      [{ registry: EVIL }, rRe],
      [{ '@msn-control:registry': EVIL }, rRe],
      [{ customField: 'x' }, /Unsupported publishConfig key/i],
    ] as const)
      th(() => mkRepo({ publishConfig: c }).vt(), re);
    for (const [setup, re] of [
      [() => wFile(np, `registry=${EVIL}/\n`), rRe],
      [() => wFile(np, `@msn-control:registry=${EVIL}/\n`), rRe],
      [() => mkDir(np), /\.npmrc/i],
      [() => symlink('x', np), /\.npmrc/i],
    ] as const)
      wNpm(() => {
        setup();
        th(() => r.vt(), re);
      });
    if (NON_ROOT)
      wNpm(() => {
        wFile(np, `registry=${REG}/\n`, { mode: 0o000 });
        th(() => r.vt(), /EACCES|permission denied/i);
      });
    let capUrl = '';
    be(
      (
        await r.sNpm({
          sd: npmSd,
          ex: asEx((b, a, o) => {
            if (isNpm(b, a) && npmArgs(b, a)[0] === 'stage') {
              npmSt.pub = { args: npmArgs(b, a), ...o };
              capUrl = npmArgs(b, a)[2]!;
              rewrRo(pj(npmSd, TGZ), 'TAMPERED');
              chkWinLk(o.cwd);
              const [s0, ct0, b0] = getCap(capUrl),
                got = bufOf(b0, 'base64');
              eq([s0, ct0, sha(got), got.equals(r.tgz), getCap(`${new URL(capUrl).origin}/x`)[0], getCap(capUrl, 'POST')[0]], [200, OCT, r.digests.sha256, T, 404, 404]);
              rewrRo(pj(npmSd, TGZ), r.tgz);
              return '';
            }
            return r.mEx(npmSt)(b, a, o);
          }),
        })
      ).action,
      S_PB,
    );
    th(() => getCap(capUrl));
    const pub = npmSt.pub!,
      uArg = argAfter(pub.args, K_UC),
      gArg = argAfter(pub.args, K_GC);
    match(capUrl, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/[0-9a-f]{48}/${TGZ}$`));
    hasArgs(pub.args, [...sp(`--registry ${REG} --@msn-control:registry=${REG}`), K_UC, K_GC]);
    be(pub.env?.npm_config_registry, REG);
    ne(gArg, uArg);
    if (PX) {
      eq([pub.cwd, uArg, gArg], ['/dev', '/dev/null', DG]);
      chkReg('/dev', uArg, gArg, ['--registry', REG]);
    }
  });
  it('gh release & >1.5MiB asset', async () => {
    const r = getRepo(),
      envG = { ...r.tagEnv, ...GT },
      tRe = /GitHub tag voyager163\/missionspec@v0\.1\.0/,
      aRe = /Asset ".*\.tgz" mismatch/,
      rpRe = /repository/i,
      pEx = (ex: ExecFn, x?: Opts) => r.pGh({ env: envG, ex, ...x }),
      pG = (s: Opts, x?: Opts) => pEx(r.mEx(s), x),
      ghCnt = (s: Opts) => [s.ghCr, s.ghDr, s.ghPt | 0, s.ghUp?.length],
      badGh: Opts = { ghOk: F, remSha: 'f'.repeat(40) },
      ks = sp('GH_REPO GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN GITHUB_API_URL GITHUB_SERVER_URL'),
      ghSd = r.mStg(),
      expB = rFile(pj(ghSd, BF)),
      ghSt: Opts = { ghOk: F, tagObj: '12'.repeat(20) },
      fl: Opts = { ghOk: F, failUp: BF },
      flEx = r.mEx(fl),
      drf: Opts = {
        ghOk: F,
        onUp: (s: Opts) => {
          if (s.ghUp.length === 1) s.remSha = 'e'.repeat(40);
        },
      },
      part: Opts = { ghOk: T, ghAs: [{ id: 11, name: TGZ, bytes: r.tgz }] };
    be(pSlug({ repository: { type: 'git', url: PKG_URL } }), SLUG);
    be(pSlug({ repository: 'git@github.com:voyager163/missionspec.git' }, { [KR]: 'Voyager163/MissionSpec' }), SLUG);
    for (const [p, e, re] of [
      [{}, U, rpRe],
      [{ repository: { url: 'https://gitlab.com/a/b.git' } }, U, rpRe],
      [{ repository: PKG_URL }, { [KR]: 'x/y' }, /GITHUB_REPOSITORY/],
    ] as const)
      th(() => pSlug(p, e), re);
    th(() => pG(badGh, { env: { ...envG, GH_REPO: 'x/y' } }), tRe);
    be(
      badGh.ghLog?.some((c: Opts) => c.args[0] === 'release'),
      F,
    );
    let tamp = F;
    eq(
      pEx(
        asEx((b, a, o) => {
          if (isGh(b) && !tamp && (a[0] === 'release' || a.some((x) => x.startsWith(UP_PFX)))) {
            tamp = T;
            tamper(ghSd, SNS);
            chkWinLk(o.cwd);
            chkWinLk(o.env.GH_CONFIG_DIR);
          }
          return r.mEx(ghSt)(b, a, o);
        }),
        { sd: ghSd, env: { ...envG, [KR]: SLUG, ...toEnv(ks, EVIL) } },
      ),
      ghRes('created'),
    );
    const byN = fromEnt((ghSt.ghUp ?? []).map((u: Opts) => [u.name, u.input]));
    eq([tamp, ...ghCnt(ghSt), byN[TGZ].equals(r.tgz), byN[CS].toString(), byN[BF].equals(expB)], [T, 1, F, 1, 3, T, r.cs, T]);
    for (const c of ghSt.ghLog) {
      eq([c.env?.GH_TOKEN, c.env?.GH_HOST, ...(PX ? [c.cwd, c.env?.GH_CONFIG_DIR] : [])], ['tok', 'github.com', ...(PX ? ['/dev', DH] : [])]);
      noKeys(c.env, [KR, ...ks]);
    }
    th(() => pEx(flEx), /upload failed/);
    eq(ghCnt(fl), [1, T, 0, 2]);
    delete fl.failUp;
    eq([pEx(flEx), ...ghCnt(fl)], [ghRes('updated'), 1, F, 1, 3]);
    th(() => pG(drf), tRe);
    eq([drf.ghDr, drf.ghPt | 0, drf.ghUp.length], [T, 0, 1]);
    th(() => pG({ ghOk: F, ghLs: [41, 42].map((id) => ({ id, tag_name: TAG, draft: T, assets: [] })) }), /Conflicting releases/);
    eq([pG(part), part.ghUp?.length, part.ghPt | 0], [ghRes('updated'), 2, 0]);
    th(() => pG({ ghOk: T, ghAs: [{ id: 11, name: TGZ, bytes: bufOf('bad') }] }), aRe);
    const bigN = 1700_000,
      bigR = mkRepo({
        tgzB: mkTgz([
          [TP, BJ],
          ['package/b.bin', randomBytes(bigN)],
        ]),
      }),
      bigF = pj(mkTmp('bg'), 'a.bin'),
      bEnv = { ...bigR.tagEnv, ...GT };
    expect(bigR.tgz.byteLength).toBeGreaterThan(bigN);
    let realN = 0,
      extra = 0;
    const bigEx = bigR.mEx({
      ghOk: F,
      proc: (bs: Buffer, o: Opts) => {
        realN++;
        wFile(bigF, extra ? bCat([bs, bAlloc(extra, 7)]) : bs);
        return exSync(NODE, ['-e', 'process.stdout.write(require("fs").readFileSync(process.argv[1]))', bigF], {
          cwd: o?.cwd,
          maxBuffer: o?.maxBuffer,
        });
      },
    });
    eq([bigR.pGh({ env: bEnv, ex: bigEx }), realN], [ghRes('created'), 6]);
    extra = 1;
    th(() => bigR.pGh({ env: bEnv, ex: bigEx }), aRe);
  });
  it('follows GitHub release pagination at and beyond 1000 releases and detects duplicates on later pages', () => {
    const r = getRepo(),
      sd = r.mStg(),
      relP = `repos/${SLUG}/releases`;
    for (const [total, targets, duplicate, draft] of [[1000, [0], F, T], [1001, [1000], F, T], [1201, [5, 1100], T, T], [101, [0, 100], T, F]] as const) {
      const st: Opts = { ghOk: T, ghDr: draft },
        ex = r.mEx(st),
        releases = Array.from({ length: total }, (_, i) => ({ id: 1000 + i, tag_name: `v9.0.${i}`, draft: F, assets: [] as Opts[] })),
        requested: number[] = [];
      for (const [i, index] of targets.entries()) releases[index] = { id: i ? 43 : 42, tag_name: TAG, draft: i ? T : draft, assets: [] };
      const paged = asEx((b, a, o) => {
        if (isGh(b) && a[0] === 'api' && a[1]?.startsWith(`${relP}?per_page=100`)) {
          hasArgs(a, ['--include']);
          const page = Number(new URL(a[1], 'https://api.github.com').searchParams.get('page') ?? 1);
          requested.push(page);
          const next = page * 100 < total ? page + 1 : null,
            link = next ? `link: <https://api.github.com/repositories/123/releases?per_page=100&page=${next}>; rel="next", <https://api.github.com/repositories/123/releases?per_page=100&page=${Math.ceil(total / 100)}>; rel="last"\r\n` : '',
            last = page === 1 ? '' : `Link: <https://api.github.com/repositories/123/releases?per_page=100&page=${page - 1}>; rel="prev"\r\n`;
          return `HTTP/2.0 200 OK\r\n${last}${link}\r\n${jstr(releases.slice((page - 1) * 100, page * 100))}`;
        }
        return ex(b, a, o);
      });
      if (duplicate) th(() => r.pGh({ sd, ex: paged }), /Conflicting releases/);
      else eq(r.pGh({ sd, ex: paged }), ghRes('updated'));
      eq(requested, Array.from({ length: Math.ceil(total / 100) }, (_, i) => i + 1));
      be(st.ghCr, U);
      be(st.ghPt | 0, duplicate ? 0 : 1);
    }
  });
  it.each([2, 3, 4])('rejects an asset disappearing at release read %i', (at) => {
    const r = getRepo(), st: Opts = { ghDr: T }, ex = r.mEx(st);
    let reads = 0;
    const drift = asEx((b, a, o) => {
      if (isGh(b) && a[1] === `repos/${SLUG}/releases/42` && ++reads === at) st.ghAs.pop();
      return ex(b, a, o);
    });
    th(() => r.pGh({ sd: r.mStg(), ex: drift }), /Assets/);
    be(st.ghPt | 0, at === 4 ? 1 : 0);
  });

  it('stops publication on tag drift during final asset downloads', () => {
    const r = getRepo(), st: Opts = { ghDr: T }, ex = r.mEx(st);
    let downloads = 0;
    const drift = asEx((b, a, o) => {
      const result = ex(b, a, o);
      if (isGh(b) && a[1]?.includes('/assets/') && ++downloads === 6) st.remSha = 'e'.repeat(40);
      return result;
    });
    th(() => r.pGh({ sd: r.mStg(), ex: drift }), /GitHub tag/);
    be(st.ghPt | 0, 0);
  });

  it('recovers a retained starter asset on retry without deleting other release assets', () => {
    const r = getRepo(),
      sd = r.mStg(),
      bundle = rFile(pj(sd, BF)),
      st: Opts = { ghOk: F, failUp: BF, retainStarter: T },
      ex = r.mEx(st),
      publish = () => r.pGh({ sd, ex });
    th(publish, /upload failed/);
    const starter = st.ghAs.find((a: Opts) => a.name === BF);
    eq([st.ghCr, st.ghDr, st.ghPt | 0, st.ghUp.map((a: Opts) => a.name), starter.state, starter.size, st.ghDel], [1, T, 0, [TGZ, CS], 'starter', 0, U]);
    delete st.failUp;
    eq(publish(), ghRes('updated'));
    eq([st.ghCr, st.ghDr, st.ghPt, st.ghUp.map((a: Opts) => a.name), st.ghDel], [1, F, 1, [TGZ, CS, BF], [starter.id]]);
    eq(
      st.ghAs.map((a: Opts) => a.name),
      SNS,
    );
    const uploaded = st.ghAs.find((a: Opts) => a.name === BF);
    ne(uploaded.id, starter.id);
    eq([uploaded.bytes.equals(bundle), sha(uploaded.bytes), st.ghUp[2].input.equals(bundle)], [T, sha(bundle), T]);
    expect(st.ghLog.some((c: Opts) => c.args[0] === 'api' && c.args.includes('DELETE') && c.args.includes(`repos/${SLUG}/releases/assets/${starter.id}`))).toBe(T);
    expect(st.ghLog.some((c: Opts) => c.args[0] === 'api' && c.args.includes(`repos/${SLUG}/releases/assets/${starter.id}`) && !c.args.includes('DELETE'))).toBe(F);
    eq(publish(), ghRes(V_EX));
    eq([st.ghUp.length, st.ghDel], [3, [starter.id]]);
  });
  it('refuses to delete starter assets in published releases or with ambiguous identity or metadata', () => {
    const r = getRepo(),
      sd = r.mStg(),
      bundle = rFile(pj(sd, BF)),
      starter = (overrides: Opts = {}) => ({ id: 3, name: BF, state: 'starter', size: 0, ...overrides }),
      assets = (a: Opts, extra: Opts[] = []) => [{ id: 1, name: TGZ, bytes: r.tgz }, { id: 2, name: CS, bytes: bufOf(r.cs) }, a, ...extra],
      cases: [Opts, RegExp][] = [
        [{ ghDr: F, ghAs: assets(starter()) }, /not in a draft release/],
        [{ ghDr: T, ghAs: assets(starter({ state: 'processing' })) }, /Asset .* mismatch/],
        [{ ghDr: T, ghAs: assets(starter({ state: U, bytes: bufOf('') })) }, /Asset .* mismatch/],
        [{ ghDr: T, ghAs: assets(starter(), [{ id: 4, name: BF, state: 'starter' }]) }, /Asset .* mismatch/],
        [{ ghDr: T, ghAs: assets(starter({ id: 2 })) }, /duplicate asset ID/],
        [{ ghDr: T, ghAs: assets(starter({ id: Number.MAX_SAFE_INTEGER + 1 })) }, /Asset .* mismatch/],
        [{ ghDr: T, ghAs: assets(starter(), [{ id: 4, name: 'unrelated.txt', state: 'starter' }]) }, /Bad asset/],
        [{ ghDr: T, ghAs: assets(starter({ size: bundle.byteLength + 1 })) }, /untrusted starter asset/],
        [{ ghDr: T, ghAs: assets(starter({ digest: `sha256:${'f'.repeat(64)}` })) }, /untrusted starter asset/],
      ];
    for (const [state, error] of cases) {
      const st: Opts = { ghOk: T, ...state };
      th(() => r.pGh({ sd, ex: r.mEx(st) }), error);
      eq([st.ghDel, st.ghUp, st.ghPt | 0], [U, U, 0]);
    }
  });
  it('rechecks starter ownership before deletion and reports deletion failures without uploading', () => {
    const r = getRepo(),
      sd = r.mStg(),
      starter = () => ({ id: 3, name: BF, state: 'starter', size: 0 }),
      assets = () => [{ id: 1, name: TGZ, bytes: r.tgz }, { id: 2, name: CS, bytes: bufOf(r.cs) }, starter()];
    for (const change of ['published', 'replaced', 'denied']) {
      const st: Opts = { ghOk: T, ghDr: T, ghAs: assets() };
      let reads = 0;
      const ex = asEx((b, a, o) => {
        if (isGh(b) && a[0] === 'api' && a[1] === `repos/${SLUG}/releases/42` && ++reads === 2) {
          if (change === 'published') st.ghDr = F;
          if (change === 'replaced') st.ghAs[2] = { ...starter(), id: 4 };
          if (change === 'denied') st.failDelete = 3;
        }
        return r.mEx(st)(b, a, o);
      });
      th(() => r.pGh({ sd, ex }), change === 'published' ? /not in a draft release/ : change === 'replaced' ? /starter asset 3 changed/ : /Unable to delete starter asset .* \(3\).*403/);
      eq([st.ghDel, st.ghUp, st.ghPt | 0], [U, U, 0]);
    }
  });
  it('ancestor chain & snapshot', async () => {
    const r = getRepo(),
      sd = r.mStg(),
      nsRe = /non-sticky/i,
      gLs: TmpRoot[] = [],
      gDir = aRoot(gLs, 'ms-rh-g-');
    rename(gDir, pj(tRoot(), 'go'));
    mk7(gDir);
    wFile(pj(gDir, 'keep'), '1');
    try {
      cRoots(gLs);
      be(rText(pj(gDir, 'keep')), '1');
    } finally {
      rmDir(gDir, RM_RF);
    }
    if (PX) {
      for (const mode of [0o777, 0o775]) {
        const bad = mkTmp(`b${mode}`, 0o700),
          sub = pj(bad, 's'),
          ghSt: Opts = { ghOk: T, ghCalls: 0 },
          tEnv = { ...r.tagEnv, TMPDIR: bad };
        chmod(bad, mode);
        mk7(sub);
        let npmN = 0;
        for (const d of [bad, sub]) {
          th(() => rh.assertTrustedNonReplaceableParentChainSync(d), nsRe);
          await rj(r.pack({ sd: pj(d, 'o') }), nsRe);
        }
        for (const p of [{ [K_SPD]: bad }, { env: { ...r.tagEnv, TMPDIR: sub } }]) th(() => r.snap({ sd, ...p }, () => 1), nsRe);
        await rj(
          r.sNpm({
            sd,
            env: tEnv,
            ex: asEx((b, a, o) => (isNpm(b, a) ? (npmN++, '') : r.mEx()(b, a, o))),
          }),
          nsRe,
        );
        th(() => r.pGh({ sd, env: tEnv, ex: r.mEx(ghSt) }), nsRe);
        eq([npmN, ghSt.ghCalls], [0, 0]);
      }
    }
    r.snap({ sd }, (s: any) => {
      const d = s[K_SN];
      chkReg(d, s[K_UN], s[K_GN]);
      if (PX) {
        be(modeOf(d), 0o500);
        chkSwp(d);
      } else chkWinLk(d);
    });
    if (PX) {
      let mv = '';
      await rj(
        r.snap({ sd, [K_SPD]: mkTmp('sp') }, async (s: any) => {
          const d = s[K_SN];
          mv = `${d}-mv`;
          rename(d, mv);
          mk7(d);
          wFile(pj(d, 'k'), 'ok');
        }),
        DIR_RE,
      );
      be(rText(pj(mv.slice(0, -3), 'k')), 'ok');
      chmod(mv, 0o700);
    }
  });
  it('F-009: stage caps & CLI', async () => {
    const r = getRepo(),
      sd = aTmp('retry'),
      pDl = (a: S, b: S, w: S | undefined = r.root, e?: Opts) => prepDl(a, b, w, e);
    let corrupt = T;
    const ex = asEx((b, a, o) => (isNpm(b, a) && npmArgs(b, a)[0] === 'pack' ? (wFile(pj(argAfter(a, K_PD), TGZ), corrupt ? 'bad' : r.tgz), jstr([{ filename: TGZ }])) : r.mEx()(b, a, o)));
    await rj(r.pack({ sd, ex }), /Qualification bundle mismatch/i);
    isGone(sd);
    corrupt = F;
    const p = await r.pack({ sd, ex }),
      bd = mkTmp('bd', 0o755),
      dst = aTmp('dst'),
      dBox = mkTmp('db'),
      M64 = 'X'.repeat(65537),
      UR = /Unexpected stage files/,
      mkDl = (nm: S, ov: Opts = {}, ex5?: S) => {
        const d = mkTmp(nm, 0o755);
        for (const f of [...SNS, MF]) if (!(f in ov)) cpFile(pj(sd, f), pj(d, f));
        for (const [k, v] of oEnt(ov)) wFile(pj(d, k), v);
        if (ex5) wFile(pj(d, ex5), 'x');
        if (NON_ROOT) {
          chmod(pj(d, TGZ), 0o000);
          chmod(pj(d, BF), 0o000);
        }
        return d;
      };
    cpFile(p.tarballPath, pj(bd, TGZ));
    symlink(p.checksumPath, pj(bd, 'z.sha256'));
    th(() => pDl(bd, dst), /Symlink is not permitted/i);
    th(() => pDl(sd, dst, r.root, { [KC]: 'f'.repeat(40) }), /CANDIDATE_COMMIT_SHA/);
    goneAll([dst, `${dst}.lock`]);
    th(() => rdReg(sd, MF, U, 8), /Size>8/);
    const dW = mkDl('dw', { 'w.sha256': '0' });
    unlink(pj(dW, CS));
    for (const [d, re] of [
      [mkDl('d5', { [MF]: M64 }, 'e.txt'), UR],
      [mkDl('dm', { [MF]: M64 }), /Size>65536/],
      [mkDl('dc', { [CS]: '0'.repeat(4097) }), /Size>4096/],
      [dW, UR],
    ] as const) {
      th(() => pDl(d, pj(dBox, 'o')), re);
      eq(lsDir(dBox), []);
    }
    pDl(sd, dst, U, { [KWT]: r.root, [KC]: r.head, [KB]: r.head });
    be(rdMan(dst, r.root).filename, TGZ);
    const ghSt: Opts = { ghOk: T, ghCalls: 0 },
      ghEx = r.mEx(ghSt),
      bads = [[K_ST], [K_ST, 'bad'], [K_ST, '--x'], [K_ST, 'pack', K_ST, 'pack']];
    for (const [o, re] of [
      [{ expectedTag: 'v0.9.9' }, /expectedTag/],
      [{ env: { [KIT]: 'v0.2.0', [KS]: r.head } }, /Release tag/],
    ] as const)
      th(() => r.pGh({ ...o, sd, ex: ghEx }), re);
    be(ghSt.ghCalls, 0);
    eq(r.pGh({ sd, ex: ghEx }), ghRes(V_EX));
    eq(pArgs([]), { step: U });
    for (const s of sp('pack stage-npm publish-github')) eq(pArgs([K_ST, s]), { step: s });
    for (const a of bads) th(() => pArgs(a), /--step/);
    th(() => pArgs(['--x']), /Unknown CLI arguments/);
    let calls = 0;
    for (const argv of [bads[0]!, bads[1]!, ['--x']]) await rj(runWf({ argv, execFileImpl: asEx(() => (calls++, '')) }));
    be(calls, 0);
  });
  it('F-011: workflow & drift', async () => {
    const WFD = '.github/workflows',
      wf = rText(wt(repoTop, `${WFD}/release.yml`, WFD)),
      js = /node -e '([\s\S]*?)'/.exec(wf)![1]!,
      r = mkRepo(),
      ex = r.mEx({ ghOk: F }),
      out = pj(mkTmp('gh'), 'o.txt'),
      runJs = (DEVELOP_SHA: S, pipe?: boolean) =>
        exSync(NODE, ['-e', js], {
          cwd: r.root,
          env: { ...gitEnv(), [KIT]: TAG, DEVELOP_SHA, GITHUB_OUTPUT: out },
          ...(pipe ? PIPE : {}),
        }),
      dl = aTmp('dl'),
      sd = aTmp('steps'),
      eEnv = {
        [KS]: r.head,
        [KRT]: 'branch',
        [KRN]: 'develop',
        [KIT]: TAG,
        [KC]: r.head,
        [KB]: r.head,
        [KSD]: dl,
      },
      sEnv = { ...eEnv, [KSD]: sd },
      body = jstr({ ...BP, dist: { shasum: r.digests.sha1, integrity: r.digests.integrity } }),
      unp = { [KRT]: 'tag', [KRN]: TAG },
      s1 = r.mStg(),
      s1b = pj(s1, BF),
      onRef =
        (a: S[], f: S) =>
        ({ root, baseCommit }: Opts) => {
          co(root, ...a);
          const headOid = cFile(root, f, 'x', f);
          co(root, '-f', '--detach', baseCommit);
          return { headOid };
        };
    wFile(out, '');
    expect(wf).not.toMatch(/^\s*push\s*:/m);
    match(wf, /^\s*workflow_dispatch\s*:/m);
    expect(wf).not.toContain('--is-ancestor');
    be(wf.match(/if:\s*github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/develop'/g)?.length, 4);
    await rj(runWf({ env: { [KWT]: '   ' }, step: 'pack', execFileImpl: ex }), /Invalid RELEASE_WORKTREE_ROOT/);
    runJs(r.head);
    be(rText(out), `release_tag=${TAG}\ncandidate_sha=${r.head}\ntrusted_workflow_sha=${r.head}\n`);
    eq((await r.wf('pack', eEnv, { ex })).packed?.digests, r.digests);
    prepDl(dl, sd, r.root);
    be((await r.wf('stage-npm', sEnv, { ex, fetchImpl: f404 })).npmResult?.action, S_PB);
    const driftStage = r.mStg(), driftEx = (bin: S, args: S[], opt?: Opts) => {
      if (isNpm(bin, args) && args.includes('publish')) { const p = pj(driftStage, CS); rewrRo(p, 'x'.repeat(rFile(p).length)); }
      return ex(bin, args, opt);
    };
    await rj(r.sNpm({ sd: driftStage, ex: driftEx, fetchImpl: f404 }), /Digest/);
    eq((await r.wf('publish-github', sEnv, { ex })).githubResult, ghRes('created'));
    be((await r.sNpm({ env: unp, sd, ex, fetchImpl: mFetch(body) })).action, V_EX);
    rewrRo(s1b, `${rText(s1b)}\n`);
    th(() => r.pGh({ sd: s1, ex }), /Staged qualification bundle digest mismatch/i);
    chmod(s1b, 0o600);
    unlink(s1b);
    th(() => r.snap({ sd: s1 }, () => 1), /ENOENT|v1-qualification-bundle\.json/i);
    const tip = cFile(r.root, 'P', 'x', 'a');
    th(() => runJs(tip, T), /develop has advanced/i);
    co(r.root, '--orphan', 'u');
    const orph = cFile(r.root, 'U', 'x', 'o');
    co(r.root, '-f', '--detach', r.head);
    for (const [k, v] of [[KC, ''], [KB, 'bad'], [KS, 'bad'], ...[KC, KS, KB].map((x) => [x, tip]), [KB, orph]]) {
      const env = { ...eEnv, [k!]: v },
        re = new RegExp(`${!v || v === 'bad' ? 'Invalid ' : ''}${k}`);
      th(() => r.vt({ env, ex }), re);
      await rj(r.sNpm({ env, sd, ex }), re);
    }
    await rj(
      r.sNpm({
        env: unp,
        sd,
        ex,
        fetchImpl: (async () => (cFile(r.root, 'D', 'x', 'r'), gitIn(r.root, 'tag', '-f', TAG), new Response(body))) as any,
      }),
      /drifted/i,
    );
    wFile(wt(r.root, '.npmrc'), '//registry.npmjs.org/:_authToken=npm_SEC_9\n');
    try {
      for (const [fn, re] of [
        [() => rh.normalizeRegistryUrl('https://u:SEC_8@evil.ex/', 'publishConfig.registry'), /publishConfig\.registry/],
        [() => r.vt(), /\.npmrc at line 1/],
      ] as const) {
        let m = '';
        try {
          fn();
        } catch (e) {
          m = String(e);
        }
        match(m, re);
        expect(m).not.toContain('SEC_');
      }
    } finally {
      unlink(wt(r.root, '.npmrc'));
    }
    const rawB = bufOf([0xff, 0xfe, 0xfd]);
    be(
      rh.gitShowSha256(
        asEx(() => rawB),
        r.root,
        ['show', 'HEAD:b'],
      ),
      sha(rawB),
    );
    await rejAll(mkRepo({ bPat: { [K_PJ]: sha('bad') } }), /packageJsonSha256/i);
    for (const [a, f] of [
      [['-b', 's'], 'S'],
      [['--orphan', 'o'], 'O'],
    ] as const)
      await rejAll(mkRepo({ preB: onRef([...a], f) }), /not an ancestor/i);
  });
  it('tar validation', async () => {
    eq(tarMan(BT), BP);
    const E = `{"name":"@evil/p","version":"${VER}"}\n`,
      dup = /Duplicate/i,
      te = (n: S, c: S | Buffer = '', t?: S): TarSpec => [n, c, t],
      pte = (s: S, c: S | Buffer = '', t?: S) => te(`package/${s}`, c, t),
      px = (c: S, t = 'x') => te('PaxHeader/p', c, t),
      pkgE = te(TP, BJ),
      badTar = (es: TarSpec[], re?: RegExp) => th(() => tarMan(mkTgz(es)), re),
      raw = gunzipSync(BT).subarray(0, -1024),
      nz = bAlloc(512);
    eq(tarMan(mkTgz([pte('', '', '5'), px(pax('path', TP) + pax('mtime', '1')), pte('s.json', BJ)])), BP);
    th(() => tarMan(bufOf('bad')), /gzip/i);
    nz[7] = 1;
    th(() => tarMan(gzipSync(raw)), /Invalid tar trailer/i);
    for (const t of [bAlloc(512), bCat([bAlloc(1024), nz])]) th(() => tarMan(gzipSync(bCat([raw, t]))), /Invalid tar EOF/i);
    for (const [es, re] of [
      [[pte('R', 'x')], /Missing/i],
      [[te(TP, '', '2')], /typeflag/i],
      [[pkgE, te(TP, E)], dup],
      [[pkgE, pte('PACKAGE.JSON', E)], dup],
      [[pte('R.md', 'a'), pte('r.md', 'b'), pkgE], dup],
      [[px(pax('linkpath', 'package/e')), pkgE], /PAX/i],
      [[px(pax('size', '10')), pkgE], /PAX/i],
    ] as const)
      badTar([...es], re);
    for (const es of [
      [pte(`./${PJ}`, E), pkgE],
      [pkgE, pte(`./${PJ}`, E)],
      [pte(`../${TP}`, E)],
      [pte(`/${PJ}`, BJ)],
      [te('package//', '', '5')],
      [te(`other/${PJ}`, BJ)],
      [px(pax('mtime', '1'), 'g')],
      [px(`99 path=${TP}\n`), pkgE],
      [pte('c', 'f'), pte('c/n.js', 'x'), pkgE],
      [pte('c/n.js', 'x'), pte('c', 'f'), pkgE],
    ])
      badTar(es);
    await rejAll(mkRepo({ bPat: { packageName: '@evil/p' } }), /Qualification bundle mismatch/i);
    for (const ov of [{ name: '@evil/p' }, { publishConfig: { tag: 'next' } }, { bin: { missionspec: 'b.js' } }, { private: T }])
      await rj(mkRepo({ tgzB: mkTgz([te(TP, jstr({ ...BP, ...ov }))]) }).pack(), /Tarball package\/package\.json mismatch/i);
    let n = 0;
    const cf = (() => ++n && f404()) as any;
    for (const [o, re] of [
      [{ packageName: '@evil/o' }, /Explicit packageName/],
      [{ packageVersion: '9.9.9' }, /expectedTag|packageVersion/],
    ] as const)
      await rj(getRepo().sNpm({ ...o, fetchImpl: cf }), re);
    be(n, 0);
  });
  it('locks & .reclaim', async () => {
    const r = getRepo(),
      bx = r.mEx(),
      sd0 = aTmp('f5'),
      l0 = `${sd0}.lock`,
      lk = (d: S, h?: Opts) => rh.acquireShortStageCommitLockSync(d, r.root, h),
      wLk = async (fn: (d: S, lp: S, rd: S) => any, raw = LKD) => {
        const d = aTmp('lk'),
          lp = `${d}.lock`,
          rd = `${lp}.reclaim`;
        w6(lp, raw);
        try {
          await fn(d, lp, rd);
        } finally {
          rmDir(rd, RM_RF);
          rmDir(lp, { force: T });
        }
      };
    w6(l0, LKD);
    let locked = F;
    const rec = await r.pack({
      sd: sd0,
      ex: asEx((b, a, o) => ((isNpm(b, a) || isGitBin(b)) && exists(l0) && rJson(l0).pid === PID && (locked = T), bx(b, a, o))),
    });
    be(locked, F);
    be(rec[KSG], rp(sd0));
    goneAll([l0, `${l0}.reclaim`]);
    for (const raw of ['', '{"pid":', 'locked\n', LKL])
      await wLk(async (d, lp, rd) => {
        await rj(r.pack({ sd: d, ex: bx }), CNT_RE);
        be(rText(lp), raw);
        isGone(rd);
      }, raw);
    await wLk((d, lp, rd) => {
      let saw = F;
      const rel = lk(d, {
        onStaleLockObserved: (x: any) => {
          saw = lstat(x.reclaimDir).isDirectory();
          th(() => lk(d), CNT_RE);
        },
      });
      try {
        be(saw, T);
        isGone(rd);
        be(rJson(lp).pid, PID);
        th(() => lk(d), CNT_RE);
      } finally {
        rel();
      }
      isGone(lp);
    });
    for (const live of [F, T])
      await wLk((d, lp, rd) => {
        mk7(rd);
        if (live) w6(pj(rd, KO), LKL);
        th(() => lk(d), CNT_RE);
        be(rText(lp), LKD);
      });
    for (const mv of [F, T])
      await wLk((d, lp, rd) => {
        th(
          () =>
            lk(d, {
              onStaleLockObserved: () => (mv ? (w6(`${lp}.l`, LKL), rename(`${lp}.l`, lp)) : (unlink(lp), w6(lp, LKL))),
            }),
          CNT_RE,
        );
        be(rText(lp), LKL);
        isGone(rd);
      });
    await wLk(async (d, lp, rd) => {
      mk7(rd);
      w6(pj(rd, KO), LK9);
      w6(pj(rd, 'stale.lock'), LKD);
      be((await r.pack({ sd: d, ex: bx }))[KSG], rp(d));
      goneAll([lp, rd]);
    }, LK9);
    await wLk((d, _lp, rd) => {
      const t = new Date(Date.now() - 60_000);
      mk7(rd);
      fs.utimesSync(rd, t, t);
      lk(d)();
      isGone(rd);
    });
  });
  it('F-006/F-008/F-012: journal & rmdir', async () => {
    const r = getRepo(),
      box = mkTmp('f12'),
      at = (n: S) => pj(box, n),
      sd = at('ex'),
      jSd = `${sd}${JSFX}`,
      KF = 'keep.txt',
      recRe = /Unrecognized or conflicting stage replacement state/,
      rc = (d: S) => rh.recoverStageReplaceJournalSync(d, r.root),
      rjP = (d: S, hooks: Opts, re: RegExp) => rj(r.pack({ sd: d, hooks }), re),
      chkBk = (b: S, j: S, v: S) => ([b, j].forEach(isHere), be(rText(pj(b, KF)), v));
    mk7(sd);
    const ino0 = inoOf(sd),
      sTmp = `${jSd}.tmp-${DP2}`;
    let saw = F,
      tJp = '';
    w6(sTmp, 'p');
    await rjP(
      sd,
      {
        skipRollback: T,
        onAfterJournalTmpWrite: (x: any) => {
          tJp = at(x.tmpJournalLeaf);
          isGone(at(x[K_JL]));
          isHere(tJp);
          die('ct');
        },
      },
      /ct/,
    );
    goneAll([jSd, sTmp]);
    isHere(tJp);
    be(inoOf(sd), ino0);
    await rjP(
      sd,
      {
        [H_ABK]: (x: any) => {
          saw = !exists(x[K_FD]) && exists(at(x[K_BL])) && exists(at(x[K_JL]));
          die('cr');
        },
      },
      /cr/,
    );
    goneAll([tJp, jSd, `${sd}.lock`]);
    be(saw, T);
    be(inoOf(sd), ino0);
    be((await r.pack({ sd }))[KSG], rp(sd));
    const dPre = at('pre'),
      dBk = at('nbk1');
    mk7(dPre);
    const preIno = inoOf(dPre);
    let bkP = '',
      jpP = '',
      bk1 = '',
      jp1 = '',
      sawC = F;
    await rjP(
      dPre,
      {
        [H_BBK]: (x: any) => {
          bkP = at(x[K_BL]);
          jpP = at(x[K_JL]);
          isHere(jpP);
          wFile(pj(x[K_FD], KF), 'p1');
        },
      },
      EMP_RE,
    );
    be(inoOf(dPre), preIno);
    be(rText(pj(dPre, KF)), 'p1');
    goneAll([bkP, jpP, `${dPre}.lock`]);
    be(
      lsDir(box).some((n) => n.startsWith(`${MP}build-`)),
      F,
    );
    mk7(dBk);
    await rjP(
      dBk,
      {
        [H_ABK]: (x: any) => {
          bk1 = at(x[K_BL]);
          wFile(pj(bk1, KF), 'b1');
        },
        [H_ACM]: (x: any) => {
          sawC = T;
          jp1 = at(x[K_JL]);
        },
      },
      recRe,
    );
    be(sawC, T);
    chkBk(bk1, jp1, 'b1');
    th(() => rc(dBk), recRe);
    chkBk(bk1, jp1, 'b1');
    const crash = async (name: S, hk = H_ABK) => {
        const d = at(name);
        mk7(d);
        const oldIno = inoOf(d),
          oldDev = devOf(d);
        let info: any = null;
        await rjP(
          d,
          {
            skipRollback: T,
            [hk]: (x: any) => {
              info = x;
              die('k9');
            },
          },
          /k9/,
        );
        const jp = at(info[K_JL]),
          j = rJson(jp);
        eq([j.parentDev, j.parentIno, j.oldDirDev, j.oldDirIno], [devOf(box), inoOf(box), oldDev, oldIno]);
        return { d, oldIno, jp, j, bk: at(info[K_BL]), nx: at(info[K_NL]) };
      },
      cBk2 = await crash('nbk2'),
      kept = (c: any) => {
        th(() => rc(c.d), recRe);
        [c.bk, c.nx, c.jp].forEach(isHere);
      };
    wFile(pj(cBk2.bk, KF), 'b2');
    th(() => rc(cBk2.d), recRe);
    chkBk(cBk2.bk, cBk2.jp, 'b2');
    for (const [id, hk, useN] of [
      ['s1', H_BBK, F],
      ['s2a', H_ABK, T],
      ['s3', H_ACM, T],
    ] as const) {
      const c = await crash(id, hk);
      if (useN) {
        const retry = await r.pack({ sd: c.d });
        be(retry[KSG], rp(c.d));
        be(retry.digests.sha256, r.digests.sha256);
      } else rc(c.d);
      be(inoOf(c.d), useN ? c.j.nextDirIno : c.oldIno);
      goneAll([c.bk, c.nx, c.jp]);
      if (useN) be(rdMan(c.d, r.root).filename, TGZ);
    }
    const s2b = await crash('s2b'),
      badM = await crash('bm'),
      badP = await crash('bp'),
      leg = at(`leg${JSFX}`);
    rmDir(s2b.nx, RM_RF);
    w6(`${s2b.d}.lock`, LKD);
    be((await r.pack({ sd: s2b.d }))[KSG], rp(s2b.d));
    goneAll([s2b.bk, s2b.jp, `${s2b.d}.lock`]);
    for (const w of sp('final backup next')) {
      const c = await crash(`c-${w}`),
        t = w === 'final' ? c.d : w === 'backup' ? c.bk : c.nx;
      if (exists(t)) rename(t, `${t}-s`);
      mk7(t);
      wFile(pj(t, 'u'), w);
      kept(c);
      await rj(r.pack({ sd: c.d }), recRe);
      be(rText(pj(t, 'u')), w);
    }
    rewrRo(pj(badM.nx, MF), `${rText(pj(badM.nx, MF))}\n`);
    w6(badP.jp, `${jstr({ ...badP.j, parentDev: '-2147483648', parentIno: '18446744073709551615' })}\n`);
    [badM, badP].forEach(kept);
    for (const [i, fn] of SNS.entries()) {
      const c = await crash(`ba${i}`);
      rewrRo(pj(c.nx, fn), `corrupt-${fn}\n`);
      kept(c);
    }
    w6(leg, `${jstr({ version: 1, finalLeaf: 'leg', backupLeaf: `${MP}prev-1`, nextLeaf: `${MP}build-1` })}\n`);
    th(() => rc(at('leg')), /Bad journal/);
    isHere(leg);
  });
});
