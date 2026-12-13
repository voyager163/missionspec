import { Buffer } from 'node:buffer';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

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
 * Validates a MissionSpec v1 six-client qualification evidence bundle.
 * @param {unknown} bundle
 * @returns {{ valid: boolean; errors: string[] }}
 */
export function verifyQualificationBundle(bundle) {
  /** @type {string[]} */
  const errors = [];

  if (typeof bundle !== 'object' || bundle === null || Array.isArray(bundle)) {
    return { valid: false, errors: ['Bundle must be a non-null JSON object.'] };
  }

  const b = /** @type {Record<string, any>} */ (bundle);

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
      errors.push(`E2E-1 outcome for "${clientId}" is "${String(run.outcome)}", expected "passed".`);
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
      errors.push(`E2E-2 outcome for "${clientId}" is "${String(run.outcome)}", expected "passed".`);
    }
    if (
      typeof run.countNotesBaselineHash !== 'string' ||
      !HEX_64_RE.test(run.countNotesBaselineHash) ||
      run.countNotesBaselineHash !== run.countNotesFinalHash
    ) {
      errors.push(
        `E2E-2 for "${clientId}" failed untouched count-notes hash verification.`,
      );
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
    if (
      entry.beforeArchive?.outcome !== 'passed' ||
      entry.beforeArchive?.repoMutations !== 0
    ) {
      errors.push(
        `DL-1 beforeArchive lookup failed or mutated repo on "${desktopId}".`,
      );
    }
    if (
      entry.afterArchive?.outcome !== 'passed' ||
      entry.afterArchive?.repoMutations !== 0
    ) {
      errors.push(
        `DL-1 afterArchive lookup failed or mutated repo on "${desktopId}".`,
      );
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
        errors.push(`Desktop "${desktopId}" adapter check ${key} is "${String(rec[key])}", expected "passed".`);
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
      errors.push(`Handoff "${spec.id}" allowed reopened sender writes (${String(h.reopenedSenderWrites)}).`);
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

  return {
    valid: errors.length === 0,
    errors,
  };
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

  return {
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
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const arg = process.argv[2];
  if (arg === '--self-test') {
    const bundle = createSyntheticQualificationBundle();
    const res = verifyQualificationBundle(bundle);
    if (!res.valid) {
      process.stderr.write(`Self-test failed: ${res.errors.join('; ')}\n`);
      process.exit(1);
    }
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

  const raw = fs.readFileSync(arg, 'utf8');
  const parsed = JSON.parse(raw);
  const res = verifyQualificationBundle(parsed);
  if (!res.valid) {
    process.stderr.write(
      JSON.stringify({ ok: false, errors: res.errors }, null, 2) + '\n',
    );
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ ok: true, errors: [] }, null, 2) + '\n');
}
