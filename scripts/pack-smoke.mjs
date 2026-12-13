import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

function runSmokeTest() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'missionspec-pack-smoke-'));
  const packDir = path.join(tmpRoot, 'pack');
  const prefixDir = path.join(tmpRoot, 'prefix');
  fs.mkdirSync(packDir, { recursive: true });
  fs.mkdirSync(prefixDir, { recursive: true });

  try {
    // Ensure dist/ is built
    execFileSync(npmCmd, ['run', 'build'], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: isWin,
    });

    // Pack tarball into isolated temp directory
    const packOut = execFileSync(npmCmd, ['pack', '--pack-destination', packDir, '--silent'], {
      cwd: rootDir,
      encoding: 'utf8',
      shell: isWin,
    }).trim();
    const tarballName = packOut.split(/\r?\n/).pop()?.trim();
    if (!tarballName) {
      throw new Error('npm pack did not produce a tarball filename');
    }
    const tarballPath = path.join(packDir, tarballName);
    if (!fs.existsSync(tarballPath)) {
      throw new Error(`Packed tarball not found at ${tarballPath}`);
    }

    // Install tarball into isolated prefix
    execFileSync(
      npmCmd,
      ['install', '--global', '--prefix', prefixDir, tarballPath, '--no-audit', '--no-fund'],
      {
        cwd: tmpRoot,
        stdio: 'inherit',
        shell: isWin,
      },
    );

    const binPath = isWin
      ? path.join(prefixDir, 'missionspec.cmd')
      : path.join(prefixDir, 'bin', 'missionspec');
    if (!fs.existsSync(binPath)) {
      throw new Error(`Installed binary not found at ${binPath}`);
    }

    const versionPlain = execFileSync(binPath, ['--version'], {
      cwd: tmpRoot,
      encoding: 'utf8',
      shell: isWin,
    }).trim();

    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    if (versionPlain !== pkg.version) {
      throw new Error(`Expected version ${pkg.version}, got ${versionPlain}`);
    }

    const versionJsonRaw = execFileSync(binPath, ['--version', '--json'], {
      cwd: tmpRoot,
      encoding: 'utf8',
      shell: isWin,
    }).trim();
    const versionJson = JSON.parse(versionJsonRaw);
    if (
      versionJson.schemaVersion !== 1 ||
      versionJson.ok !== true ||
      versionJson.data?.version !== pkg.version
    ) {
      throw new Error(`Unexpected --version --json output: ${versionJsonRaw}`);
    }

    process.stderr.write(
      `[pack-smoke] Installed ${tarballName} in temporary prefix and verified missionspec v${versionPlain}\n`,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runSmokeTest();
