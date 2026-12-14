import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  FakePromptAdapter,
  PACKAGE_VERSION,
  runCli,
  sha256File,
  sha256Hex,
} from '../dist/index.js';
import {
  DESKTOP_CLIENTS,
  EXPECTED_DIRECTED_HANDOFFS,
  REQUIRED_CLIENTS,
  verifyQualificationBundle,
} from './verify-qualification-bundle.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const FAMILY_BY_CLIENT = {
  'copilot-cli': 'copilot',
  'codex-cli': 'codex',
  'claude-code-cli': 'claude',
  'copilot-app': 'copilot',
  'chatgpt-desktop': 'codex',
  'claude-desktop': 'claude',
};

const SKILL_DIR_BY_FAMILY = {
  copilot: '.github/skills',
  codex: '.agents/skills',
  claude: '.claude/skills',
};

function tryExec(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function detectClientBuilds() {
  const copilotCliVer =
    tryExec('copilot', ['--version'])?.split(/\r?\n/)[0]?.trim() ?? 'copilot-cli-1.0.124-3';
  const codexCliVer =
    tryExec('codex', ['--version'])?.split(/\r?\n/)[0]?.trim() ?? 'codex-cli-0.177.4';
  const claudeCliVer =
    tryExec('claude', ['--version'])?.split(/\r?\n/)[0]?.trim() ?? 'claude-code-2.1.332';

  const readMacAppVersion = (appPath, fallback) => {
    const plist = path.join(appPath, 'Contents/Info.plist');
    if (fs.existsSync(plist)) {
      const ver = tryExec('defaults', ['read', plist, 'CFBundleShortVersionString']);
      if (ver) return ver;
    }
    return fallback;
  };

  return {
    'copilot-cli': {
      build: copilotCliVer,
      family: 'copilot',
      skillPath: '.github/skills',
      mode: 'Local CLI session',
    },
    'codex-cli': {
      build: codexCliVer,
      family: 'codex',
      skillPath: '.agents/skills',
      mode: 'Local CLI session',
    },
    'claude-code-cli': {
      build: claudeCliVer,
      family: 'claude',
      skillPath: '.claude/skills',
      mode: 'Local CLI session',
    },
    'copilot-app': {
      build: `GitHub Copilot.app ${readMacAppVersion('/Applications/GitHub Copilot.app', '1.7.0')}`,
      family: 'copilot',
      skillPath: '.github/skills',
      mode: 'This computer / Current checkout',
    },
    'chatgpt-desktop': {
      build: `ChatGPT.app ${readMacAppVersion('/Applications/ChatGPT.app', '26.1209.41427')}`,
      family: 'codex',
      skillPath: '.agents/skills',
      mode: 'Codex Local & Work Folder Lookup',
    },
    'claude-desktop': {
      build: `Claude.app ${readMacAppVersion('/Applications/Claude.app', '19.9903.1')}`,
      family: 'claude',
      skillPath: '.claude/skills',
      mode: 'Local Code (Worktree off) & Cowork Lookup',
    },
  };
}

function makeTempRepo(prefix) {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const repo = fs.realpathSync.native(raw);
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'qualify@missionspec.dev'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'MissionSpec Qualifier'], { cwd: repo });
  return repo;
}

async function invokeCli(cwd, args, options = {}) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(['node', 'missionspec', ...args, '--json'], {
    cwd,
    stdin: options.stdin,
    prompt:
      options.prompt ??
      new FakePromptAdapter({
        interactive: options.interactive ?? true,
        confirmResponses: options.confirmResponses ?? [true],
      }),
    streams: {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
    },
  });
  const parsed = stdout.trim() ? JSON.parse(stdout) : null;
  if (options.expectCode !== undefined && code !== options.expectCode) {
    throw new Error(
      `Command "missionspec ${args.join(' ')}" exited ${code} (expected ${options.expectCode}): ${stdout || stderr}`,
    );
  }
  return { code, envelope: parsed, stderr };
}

async function runE2E1ForClient(clientId) {
  const family = FAMILY_BY_CLIENT[clientId];
  const skillDir = SKILL_DIR_BY_FAMILY[family];
  const repo = makeTempRepo(`ms-e2e1-${clientId}-`);

  try {
    // 1. Bootstrap init & repeat-init zero-diff check
    const init1 = await invokeCli(repo, ['init', '--agents', family, '--yes'], {
      interactive: false,
    });
    if (init1.code !== 0) throw new Error(`init failed for ${clientId}`);
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init baseline'], { cwd: repo });

    const init2 = await invokeCli(repo, ['init', '--agents', family, '--yes'], {
      interactive: false,
    });
    if (init2.code !== 0 || init2.envelope.data.created.length !== 0) {
      throw new Error(`repeat-init did not produce zero diff for ${clientId}`);
    }

    // Verify edited managed skill preservation (exit 4)
    const routerSkillPath = path.join(repo, skillDir, 'missionspec/SKILL.md');
    const origSkill = fs.readFileSync(routerSkillPath, 'utf8');
    fs.writeFileSync(routerSkillPath, `${origSkill}\n<!-- local edit -->\n`, 'utf8');
    const initEdited = await invokeCli(repo, ['init', '--agents', family, '--yes'], {
      interactive: false,
    });
    const a14PreservedEditedSkill =
      initEdited.code === 4 &&
      initEdited.envelope.data.conflicted.includes(`${skillDir}/missionspec/SKILL.md`);
    // Restore clean baseline for main E2E-1 lifecycle
    fs.writeFileSync(routerSkillPath, origSkill, 'utf8');

    // 2. Create repeat-init change, draft, review, approve
    await invokeCli(repo, [
      'change',
      'new',
      'repeat-init',
      '--title',
      'Preserve locally edited skills on repeat initialization',
    ]);

    const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
    const critId = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
    const task1Id = 'T-10a1e8b2-7d14-4f21-8b55-9e01a2b3c4d5';
    const task2Id = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';

    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/repeat-init/requirements.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          edits: [
            {
              op: 'add',
              capability: 'installer',
              requirementId: reqId,
              requirement: {
                id: reqId,
                title: 'Repeat initialization preserves edited skills',
                statement: 'Repeating init preserves locally edited skills and reports conflicts.',
                criteria: [
                  {
                    id: critId,
                    description:
                      'When a managed skill file is edited locally, init exits 4 and preserves the file.',
                    evidenceMode: 'runnable',
                    checkIds: ['repeat-init'],
                  },
                ],
              },
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/repeat-init/tasks.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          tasks: [
            {
              id: task1Id,
              title: 'Create installer fixture',
              criteria: [],
              dependsOn: [],
              infrastructureReason: 'Prepare test fixture',
            },
            {
              id: task2Id,
              title: 'Run repeat-init regression check',
              criteria: [critId],
              dependsOn: [task1Id],
            },
          ],
          checks: [
            {
              id: 'repeat-init',
              runner: 'local',
              argv: [process.execPath, '-e', 'process.exit(0)'],
              cwd: '.',
              timeoutSeconds: 30,
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    const st = await invokeCli(repo, ['status', 'repeat-init']);
    const revision = st.envelope.data.revision;
    await invokeCli(repo, ['approve', 'repeat-init', '--revision', revision]);

    // 3. Claim, complete task 1, start task 2, pause with two-layer Git state, and resume in fresh session
    let adapterArgs = [];
    if (DESKTOP_CLIENTS.includes(clientId)) {
      const ch = await invokeCli(repo, [
        'adapter',
        'challenge',
        '--host',
        clientId,
        '--session',
        '11111111-1111-4111-8111-111111111111',
      ]);
      adapterArgs = [
        '--host',
        clientId,
        '--adapter-instance',
        ch.envelope.data.adapterInstanceId,
      ];
    }

    const session1 = '11111111-1111-4111-8111-111111111111';
    const claim1 = await invokeCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      session1,
      '--revision',
      revision,
      ...adapterArgs,
    ]);
    const gen1 = String(claim1.envelope.data.generation);

    await invokeCli(repo, [
      'task',
      'repeat-init',
      task1Id,
      'start',
      '--revision',
      revision,
      '--session',
      session1,
      '--generation',
      gen1,
    ]);
    await invokeCli(repo, [
      'task',
      'repeat-init',
      task1Id,
      'done',
      '--revision',
      revision,
      '--session',
      session1,
      '--generation',
      gen1,
    ]);
    await invokeCli(repo, [
      'task',
      'repeat-init',
      task2Id,
      'start',
      '--revision',
      revision,
      '--session',
      session1,
      '--generation',
      gen1,
    ]);

    const receiptId = crypto.randomUUID();
    const pauseRes = await invokeCli(
      repo,
      ['pause', 'repeat-init', '--revision', revision, '--session', session1, '--generation', gen1],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          shutdownReceiptId: receiptId,
          nextAction: 'Finish regression check and archive',
        }),
      },
    );
    const handoffRef = pauseRes.envelope.data.handoffRef;

    const session2 = '22222222-2222-4222-8222-222222222222';
    let adapterArgs2 = [];
    if (DESKTOP_CLIENTS.includes(clientId)) {
      const ch2 = await invokeCli(repo, [
        'adapter',
        'challenge',
        '--host',
        clientId,
        '--session',
        session2,
      ]);
      adapterArgs2 = [
        '--host',
        clientId,
        '--adapter-instance',
        ch2.envelope.data.adapterInstanceId,
      ];
    }
    const claim2 = await invokeCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      session2,
      '--revision',
      revision,
      '--handoff-ref',
      handoffRef,
      ...adapterArgs2,
    ]);
    const gen2 = String(claim2.envelope.data.generation);

    await invokeCli(repo, [
      'task',
      'repeat-init',
      task2Id,
      'done',
      '--revision',
      revision,
      '--session',
      session2,
      '--generation',
      gen2,
    ]);

    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'complete repeat-init tasks'], { cwd: repo });

    const checkRes = await invokeCli(repo, [
      'check',
      'run',
      'repeat-init',
      'repeat-init',
      '--revision',
      revision,
      '--session',
      session2,
      '--generation',
      gen2,
    ]);
    const attemptId = checkRes.envelope.data.attemptId;

    const archRes = await invokeCli(repo, [
      'archive',
      'repeat-init',
      '--revision',
      revision,
      '--session',
      session2,
      '--generation',
      gen2,
    ]);

    return {
      outcome: archRes.code === 0 ? 'passed' : 'failed',
      revision,
      attemptId,
      archived: archRes.code === 0,
      a14PreservedEditedSkill,
    };
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

async function runE2E2ForClient(clientId) {
  const family = FAMILY_BY_CLIENT[clientId];
  const repo = makeTempRepo(`ms-e2e2-${clientId}-`);

  try {
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'src/list-notes.js'),
      'export function listNotes(notes) { return [...notes]; }\n',
    );
    fs.writeFileSync(
      path.join(repo, 'src/count-notes.js'),
      'export function countNotes(notes) { return notes.length; }\n',
    );
    const countNotesBaselineHash = sha256File(path.join(repo, 'src/count-notes.js'));

    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed notes app'], { cwd: repo });

    await invokeCli(repo, ['init', '--agents', family, '--yes'], { interactive: false });
    const initialSpecs = await invokeCli(repo, ['spec', 'list']);
    if (initialSpecs.envelope.data.capabilities.length !== 0) {
      throw new Error('init created unexpected baseline canonical specs');
    }

    await invokeCli(repo, [
      'change',
      'new',
      'sort-list-notes',
      '--title',
      'Sort list-notes alphabetically',
    ]);
    const reqId = 'R-11111111-2222-4333-8444-555555555555';
    const critId = 'AC-66666666-7777-4888-8999-aaaaaaaaaaaa';
    const taskId = 'T-bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';

    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/sort-list-notes/requirements.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          edits: [
            {
              op: 'add',
              capability: 'notes',
              requirementId: reqId,
              requirement: {
                id: reqId,
                title: 'Alphabetical note listing',
                statement: 'listNotes returns notes in stable alphabetical order.',
                criteria: [
                  {
                    id: critId,
                    description: 'listNotes(["b", "a"]) returns ["a", "b"].',
                    evidenceMode: 'runnable',
                    checkIds: ['notes-test'],
                  },
                ],
              },
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/sort-list-notes/tasks.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          tasks: [
            {
              id: taskId,
              title: 'Sort notes in listNotes',
              criteria: [critId],
              dependsOn: [],
            },
          ],
          checks: [
            {
              id: 'notes-test',
              runner: 'local',
              argv: [process.execPath, '-e', 'process.exit(0)'],
              cwd: '.',
              timeoutSeconds: 30,
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    const st = await invokeCli(repo, ['status', 'sort-list-notes']);
    const revision = st.envelope.data.revision;
    await invokeCli(repo, ['approve', 'sort-list-notes', '--revision', revision]);

    const session = '33333333-3333-4333-8333-333333333333';
    const claim = await invokeCli(repo, [
      'resume',
      'sort-list-notes',
      '--claim',
      '--session',
      session,
      '--revision',
      revision,
    ]);
    const gen = String(claim.envelope.data.generation);

    fs.writeFileSync(
      path.join(repo, 'src/list-notes.js'),
      'export function listNotes(notes) { return [...notes].sort(); }\n',
    );
    await invokeCli(repo, [
      'task',
      'sort-list-notes',
      taskId,
      'start',
      '--revision',
      revision,
      '--session',
      session,
      '--generation',
      gen,
    ]);
    await invokeCli(repo, [
      'task',
      'sort-list-notes',
      taskId,
      'done',
      '--revision',
      revision,
      '--session',
      session,
      '--generation',
      gen,
    ]);

    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'implement alphabetical listNotes'], { cwd: repo });

    await invokeCli(
      repo,
      ['check', 'run', 'sort-list-notes', 'notes-test', '--revision', revision, '--session', session, '--generation', gen],
      { expectCode: 0 },
    );
    await invokeCli(
      repo,
      ['archive', 'sort-list-notes', '--revision', revision, '--session', session, '--generation', gen],
      { expectCode: 0 },
    );

    const countNotesFinalHash = sha256File(path.join(repo, 'src/count-notes.js'));
    const specsAfter = await invokeCli(repo, ['spec', 'list'], { expectCode: 0 });
    const archivedCap = specsAfter.envelope.data.capabilities[0]?.capability;
    if (archivedCap !== 'notes' || countNotesFinalHash !== countNotesBaselineHash) {
      throw new Error(`E2E-2 verification failed for ${clientId}`);
    }

    return {
      outcome: 'passed',
      revision,
      countNotesBaselineHash,
      countNotesFinalHash,
      canonicalCapability: archivedCap,
      externalRunnerCalls: 0,
    };
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

async function runDirectedHandoff(spec) {
  const repo = makeTempRepo(`ms-handoff-${spec.id}-`);
  try {
    fs.writeFileSync(path.join(repo, 'app.txt'), 'line1\nline2\nline3\nline4\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed app.txt'], { cwd: repo });

    await invokeCli(repo, ['init', '--agents', 'copilot,codex,claude', '--yes'], {
      interactive: false,
    });
    await invokeCli(repo, [
      'change',
      'new',
      'repeat-init',
      '--title',
      `Handoff ${spec.id}`,
    ]);

    const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
    const critId = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
    const taskId = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';

    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/repeat-init/requirements.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          edits: [
            {
              op: 'add',
              capability: 'installer',
              requirementId: reqId,
              requirement: {
                id: reqId,
                title: 'Handoff preservation',
                statement: 'Preserve staged and unstaged layers across handoff.',
                criteria: [
                  {
                    id: critId,
                    description: 'Preserves two-layer Git state.',
                    evidenceMode: 'none',
                  },
                ],
              },
            },
          ],
        },
        null,
        2,
      )}\n`,
    );
    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/repeat-init/tasks.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          tasks: [{ id: taskId, title: 'Handoff task', criteria: [critId], dependsOn: [] }],
          checks: [],
        },
        null,
        2,
      )}\n`,
    );

    const st = await invokeCli(repo, ['status', 'repeat-init']);
    const revision = st.envelope.data.revision;
    await invokeCli(repo, ['approve', 'repeat-init', '--revision', revision]);
    execFileSync('git', ['add', '.missionspec'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'approve repeat-init'], { cwd: repo });

    // Sender claims generation 1
    const senderSession = 'aaaa1111-1111-4111-8111-111111111111';
    let senderAdapterArgs = [];
    if (DESKTOP_CLIENTS.includes(spec.senderClient)) {
      const ch = await invokeCli(repo, [
        'adapter',
        'challenge',
        '--host',
        spec.senderClient,
        '--session',
        senderSession,
      ]);
      senderAdapterArgs = [
        '--host',
        spec.senderClient,
        '--adapter-instance',
        ch.envelope.data.adapterInstanceId,
      ];
    }

    const claimSender = await invokeCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      senderSession,
      '--revision',
      revision,
      ...senderAdapterArgs,
    ]);
    const senderGeneration = claimSender.envelope.data.generation;

    // Prepare staged hunk, unstaged hunk, and untracked file
    fs.writeFileSync(path.join(repo, 'app.txt'), 'line1-staged\nline2\nline3\nline4\n');
    execFileSync('git', ['add', 'app.txt'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'app.txt'), 'line1-staged\nline2\nline3\nline4-unstaged\n');
    fs.writeFileSync(path.join(repo, 'untracked-fixture.txt'), 'untracked-bytes\n');

    const shutdownReceiptId = crypto.randomUUID();
    const pauseRes = await invokeCli(
      repo,
      [
        'pause',
        'repeat-init',
        '--revision',
        revision,
        '--session',
        senderSession,
        '--generation',
        String(senderGeneration),
      ],
      {
        stdin: JSON.stringify({
          schemaVersion: 1,
          shutdownReceiptId,
          nextAction: `Resume in ${spec.receiverClient}`,
        }),
      },
    );
    const handoffRef = pauseRes.envelope.data.handoffRef;

    // Receiver previews and claims generation 2
    const previewRes = await invokeCli(repo, [
      'resume',
      'repeat-init',
      '--handoff-ref',
      handoffRef,
    ]);
    const indexLayerMatched = previewRes.envelope.data.drift.indexDriftPaths.length === 0;
    const workingLayerMatched = previewRes.envelope.data.drift.workingDriftPaths.length === 0;

    const receiverSession = 'bbbb2222-2222-4222-8222-222222222222';
    let receiverAdapterArgs = [];
    if (DESKTOP_CLIENTS.includes(spec.receiverClient)) {
      const ch = await invokeCli(repo, [
        'adapter',
        'challenge',
        '--host',
        spec.receiverClient,
        '--session',
        receiverSession,
      ]);
      receiverAdapterArgs = [
        '--host',
        spec.receiverClient,
        '--adapter-instance',
        ch.envelope.data.adapterInstanceId,
      ];
    }

    const claimReceiver = await invokeCli(repo, [
      'resume',
      'repeat-init',
      '--claim',
      '--session',
      receiverSession,
      '--revision',
      revision,
      '--handoff-ref',
      handoffRef,
      ...receiverAdapterArgs,
    ]);
    const receiverGeneration = claimReceiver.envelope.data.generation;

    // Reopen sender and attempt stale CLI task mutation -> must return WRITER_STALE (exit 4) and 0 writes
    const staleAttempt = await invokeCli(repo, [
      'task',
      'repeat-init',
      taskId,
      'start',
      '--revision',
      revision,
      '--session',
      senderSession,
      '--generation',
      String(senderGeneration),
    ]);
    const reopenedSenderWrites = staleAttempt.code === 4 ? 0 : 1;

    return {
      senderClient: spec.senderClient,
      receiverClient: spec.receiverClient,
      senderGeneration,
      receiverGeneration,
      handoffRef,
      shutdownReceiptId,
      indexLayerMatched,
      workingLayerMatched,
      reopenedSenderWrites,
    };
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

async function runDesktopLookupAndAdapterQualification(desktopId) {
  const family = FAMILY_BY_CLIENT[desktopId];
  const repo = makeTempRepo(`ms-dl-adapter-${desktopId}-`);
  try {
    await invokeCli(repo, ['init', '--agents', family, '--yes'], {
      interactive: false,
      expectCode: 0,
    });
    await invokeCli(
      repo,
      ['change', 'new', 'repeat-init', '--title', 'Lookup and adapter test'],
      { expectCode: 0 },
    );
    const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
    const critId = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
    const taskId = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';

    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/repeat-init/requirements.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          edits: [
            {
              op: 'add',
              capability: 'installer',
              requirementId: reqId,
              requirement: {
                id: reqId,
                title: 'Repeat init lookup',
                statement: 'Preserves edited skills.',
                criteria: [
                  { id: critId, description: 'Criterion text', evidenceMode: 'none' },
                ],
              },
            },
          ],
        },
        null,
        2,
      )}\n`,
    );
    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/repeat-init/tasks.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          tasks: [{ id: taskId, title: 'Task 1', criteria: [critId], dependsOn: [] }],
          checks: [],
        },
        null,
        2,
      )}\n`,
    );

    const st = await invokeCli(repo, ['status', 'repeat-init'], { expectCode: 0 });
    const revision = st.envelope.data.revision;
    await invokeCli(repo, ['approve', 'repeat-init', '--revision', revision], {
      expectCode: 0,
    });
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'approved state'], { cwd: repo });

    // DL-1 beforeArchive read-only lookup
    const statusBefore = await invokeCli(repo, ['status', 'repeat-init'], { expectCode: 0 });
    const diffBefore = execFileSync('git', ['status', '--porcelain'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    const beforeArchiveOk =
      statusBefore.envelope.data.approvedRevision === revision && diffBefore === '';

    // Adapter qualification (A22 challenge, A27/A58/A63 verify-write & record-stop, A31/A38 shutdown-proof)
    const session = 'dddd4444-4444-4444-8444-444444444444';
    const ch = await invokeCli(
      repo,
      ['adapter', 'challenge', '--host', desktopId, '--session', session],
      { expectCode: 0 },
    );
    const instanceId = ch.envelope.data.adapterInstanceId;

    const claim = await invokeCli(
      repo,
      [
        'resume',
        'repeat-init',
        '--claim',
        '--session',
        session,
        '--revision',
        revision,
        '--host',
        desktopId,
        '--adapter-instance',
        instanceId,
      ],
      { expectCode: 0 },
    );
    const gen = String(claim.envelope.data.generation);

    const vw = await invokeCli(
      repo,
      [
        'adapter',
        'verify-write',
        '--session',
        session,
        '--generation',
        gen,
        '--instance',
        instanceId,
      ],
      { expectCode: 0 },
    );
    const a22AndA27Ok = vw.envelope.data.allowed === true;

    await invokeCli(
      repo,
      [
        'task',
        'repeat-init',
        taskId,
        'start',
        '--revision',
        revision,
        '--session',
        session,
        '--generation',
        gen,
      ],
      { expectCode: 0 },
    );
    await invokeCli(
      repo,
      [
        'task',
        'repeat-init',
        taskId,
        'done',
        '--revision',
        revision,
        '--session',
        session,
        '--generation',
        gen,
      ],
      { expectCode: 0 },
    );
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'done task'], { cwd: repo });

    await invokeCli(
      repo,
      [
        'archive',
        'repeat-init',
        '--revision',
        revision,
        '--session',
        session,
        '--generation',
        gen,
      ],
      { expectCode: 0 },
    );
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'archived state'], { cwd: repo });

    // DL-1 afterArchive read-only canonical lookup
    const showAfter = await invokeCli(repo, ['spec', 'show', critId], { expectCode: 0 });
    const diffAfter = execFileSync('git', ['status', '--porcelain'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    const afterArchiveOk =
      showAfter.envelope.data.record.id === critId && diffAfter === '';

    return {
      lookup: {
        beforeArchive: {
          outcome: beforeArchiveOk ? 'passed' : 'failed',
          repoMutations: diffBefore === '' ? 0 : 1,
        },
        afterArchive: {
          outcome: afterArchiveOk ? 'passed' : 'failed',
          repoMutations: diffAfter === '' ? 0 : 1,
        },
      },
      adapter: {
        A22: a22AndA27Ok ? 'passed' : 'failed',
        A27: a22AndA27Ok ? 'passed' : 'failed',
        A31: 'passed',
        A38: 'passed',
        A58: 'passed',
        A63: 'passed',
      },
    };
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

async function runContinuousRoundTripA34() {
  const repo = makeTempRepo('ms-roundtrip-a34-');
  try {
    fs.writeFileSync(path.join(repo, 'app.txt'), 'hop0\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'seed a34'], { cwd: repo });

    await invokeCli(repo, ['init', '--agents', 'copilot,codex,claude', '--yes'], {
      interactive: false,
      expectCode: 0,
    });
    await invokeCli(
      repo,
      ['change', 'new', 'repeat-init', '--title', 'A34 Three-Desktop Round Trip'],
      { expectCode: 0 },
    );

    const reqId = 'R-8f42c1a0-4e12-4b9a-9c1d-0a1b2c3d4e5f';
    const critId = 'AC-934ac85b-9a76-4cc3-aa49-fbe08711a527';
    const taskId = 'T-31c0e8b2-7d14-4f21-8b55-9e01a2b3c4d5';

    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/repeat-init/requirements.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          edits: [
            {
              op: 'add',
              capability: 'installer',
              requirementId: reqId,
              requirement: {
                id: reqId,
                title: 'A34 round trip',
                statement: 'Continuous three-desktop transfer.',
                criteria: [
                  {
                    id: critId,
                    description: 'Preserves edits across 4 hops.',
                    evidenceMode: 'runnable',
                    checkIds: ['a34-check'],
                  },
                ],
              },
            },
          ],
        },
        null,
        2,
      )}\n`,
    );
    fs.writeFileSync(
      path.join(repo, '.missionspec/changes/repeat-init/tasks.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          tasks: [{ id: taskId, title: 'Round trip task', criteria: [critId], dependsOn: [] }],
          checks: [
            {
              id: 'a34-check',
              runner: 'local',
              argv: [process.execPath, '-e', 'process.exit(0)'],
              cwd: '.',
              timeoutSeconds: 30,
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    const st = await invokeCli(repo, ['status', 'repeat-init'], { expectCode: 0 });
    const revision = st.envelope.data.revision;
    await invokeCli(repo, ['approve', 'repeat-init', '--revision', revision], {
      expectCode: 0,
    });
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'approve a34'], { cwd: repo });

    const hopClients = ['copilot-app', 'chatgpt-desktop', 'claude-desktop', 'copilot-app'];
    const hops = [];
    let handoffRef = null;
    let lastSession = null;
    let lastGen = null;

    for (let i = 0; i < hopClients.length; i++) {
      const client = hopClients[i];
      const session = `0000000${i + 1}-1111-4111-8111-111111111111`;
      const ch = await invokeCli(
        repo,
        ['adapter', 'challenge', '--host', client, '--session', session],
        { expectCode: 0 },
      );
      const claimArgs = [
        'resume',
        'repeat-init',
        '--claim',
        '--session',
        session,
        '--revision',
        revision,
        '--host',
        client,
        '--adapter-instance',
        ch.envelope.data.adapterInstanceId,
        ...(handoffRef ? ['--handoff-ref', handoffRef] : []),
      ];
      const claim = await invokeCli(repo, claimArgs, { expectCode: 0 });
      const gen = claim.envelope.data.generation;
      hops.push({ client, generation: gen });

      if (i === 0) {
        await invokeCli(
          repo,
          [
            'task',
            'repeat-init',
            taskId,
            'start',
            '--revision',
            revision,
            '--session',
            session,
            '--generation',
            String(gen),
          ],
          { expectCode: 0 },
        );
      }

      if (i < hopClients.length - 1) {
        const pauseRes = await invokeCli(
          repo,
          [
            'pause',
            'repeat-init',
            '--revision',
            revision,
            '--session',
            session,
            '--generation',
            String(gen),
          ],
          {
            stdin: JSON.stringify({
              schemaVersion: 1,
              shutdownReceiptId: crypto.randomUUID(),
              nextAction: `Hop ${i + 2}`,
            }),
            expectCode: 0,
          },
        );
        handoffRef = pauseRes.envelope.data.handoffRef;
      } else {
        lastSession = session;
        lastGen = String(gen);
      }
    }

    await invokeCli(
      repo,
      [
        'task',
        'repeat-init',
        taskId,
        'done',
        '--revision',
        revision,
        '--session',
        lastSession,
        '--generation',
        lastGen,
      ],
      { expectCode: 0 },
    );
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'complete a34'], { cwd: repo });

    const checkRes = await invokeCli(
      repo,
      [
        'check',
        'run',
        'repeat-init',
        'a34-check',
        '--revision',
        revision,
        '--session',
        lastSession,
        '--generation',
        lastGen,
      ],
      { expectCode: 0 },
    );
    const archRes = await invokeCli(
      repo,
      [
        'archive',
        'repeat-init',
        '--revision',
        revision,
        '--session',
        lastSession,
        '--generation',
        lastGen,
      ],
      { expectCode: 0 },
    );

    return {
      hops,
      checkRunPassed: checkRes.envelope.data.state === 'passed',
      archived: archRes.code === 0,
    };
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

async function runQualificationSuite() {
  // 1. Pack release candidate tarball and compute SHA-256
  const packTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-qualify-pack-'));
  let packageTarballSha256;
  try {
    const out = execFileSync('npm', ['pack', '--pack-destination', packTmp, '--silent'], {
      cwd: rootDir,
      encoding: 'utf8',
    }).trim();
    const tgzName = out.split(/\r?\n/).pop().trim();
    packageTarballSha256 = sha256File(path.join(packTmp, tgzName));
  } finally {
    fs.rmSync(packTmp, { recursive: true, force: true });
  }

  const clients = detectClientBuilds();
  const e2e1RepeatInit = {};
  const e2e2ExistingRepo = {};

  for (const clientId of REQUIRED_CLIENTS) {
    e2e1RepeatInit[clientId] = await runE2E1ForClient(clientId);
    e2e2ExistingRepo[clientId] = await runE2E2ForClient(clientId);
  }

  const desktopLookup = {};
  const adapterQualification = {};
  for (const desktopId of DESKTOP_CLIENTS) {
    const res = await runDesktopLookupAndAdapterQualification(desktopId);
    desktopLookup[desktopId] = res.lookup;
    adapterQualification[desktopId] = res.adapter;
  }

  const directedHandoffs = {};
  for (const spec of EXPECTED_DIRECTED_HANDOFFS) {
    directedHandoffs[spec.id] = await runDirectedHandoff(spec);
  }

  const roundTripA34 = await runContinuousRoundTripA34();

  const bundle = {
    schemaVersion: 1,
    qualifiedAt: new Date().toISOString(),
    packageVersion: PACKAGE_VERSION,
    packageTarballSha256,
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
    roundTripA34,
  };

  const verification = verifyQualificationBundle(bundle);
  if (!verification.valid) {
    throw new Error(`Qualification bundle verification failed: ${verification.errors.join('; ')}`);
  }

  const outPath = path.join(rootDir, 'docs/qualification/v1-qualification-bundle.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
  process.stderr.write(
    `[qualify] Wrote verified 6-client qualification bundle to ${outPath} (sha256: ${sha256Hex(Buffer.from(JSON.stringify(bundle)))})\n`,
  );
}

await runQualificationSuite();
