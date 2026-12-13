import { MissionSpecError, type MissionSpecErrorCode } from '../cli/errors.js';
import { canonicalizeJsonRfc8785 } from './digest.js';
import { parseStrictJson } from './json-strict.js';

export interface HandoffRefPayload {
  formatVersion: 1;
  checkpointId: string;
  sourceWorktreeId: string;
  changeId: string;
  revision: string;
  writerGeneration: number;
}

const HANDOFF_REF_PREFIX = 'msref1.';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA256_REGEX = /^[0-9a-f]{64}$/;

export function validateHandoffRefPayload(
  value: unknown,
  errorCode: MissionSpecErrorCode = 'HANDOFF_CHECKPOINT_MISSING',
): HandoffRefPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MissionSpecError(errorCode, 'Invalid handoffRef payload: expected a JSON object.');
  }

  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  const expectedKeys = [
    'formatVersion',
    'checkpointId',
    'sourceWorktreeId',
    'changeId',
    'revision',
    'writerGeneration',
  ];

  if (
    keys.length !== expectedKeys.length ||
    !expectedKeys.every((k) => Object.prototype.hasOwnProperty.call(obj, k))
  ) {
    throw new MissionSpecError(
      errorCode,
      'Invalid handoffRef payload: must contain exactly formatVersion, checkpointId, sourceWorktreeId, changeId, revision, and writerGeneration.',
    );
  }

  if (obj.formatVersion !== 1) {
    throw new MissionSpecError(
      errorCode,
      `Unsupported handoffRef formatVersion: ${String(obj.formatVersion)}.`,
    );
  }

  if (typeof obj.checkpointId !== 'string' || !UUID_REGEX.test(obj.checkpointId)) {
    throw new MissionSpecError(errorCode, 'Invalid handoffRef checkpointId: must be a UUID.');
  }

  if (typeof obj.sourceWorktreeId !== 'string' || !UUID_REGEX.test(obj.sourceWorktreeId)) {
    throw new MissionSpecError(errorCode, 'Invalid handoffRef sourceWorktreeId: must be a UUID.');
  }

  if (typeof obj.changeId !== 'string' || !SLUG_REGEX.test(obj.changeId)) {
    throw new MissionSpecError(
      errorCode,
      'Invalid handoffRef changeId: must be a lowercase kebab-case slug.',
    );
  }

  if (typeof obj.revision !== 'string' || !SHA256_REGEX.test(obj.revision)) {
    throw new MissionSpecError(
      errorCode,
      'Invalid handoffRef revision: must be a 64-character lowercase hex SHA-256 digest.',
    );
  }

  if (
    typeof obj.writerGeneration !== 'number' ||
    !Number.isInteger(obj.writerGeneration) ||
    obj.writerGeneration < 1
  ) {
    throw new MissionSpecError(
      errorCode,
      'Invalid handoffRef writerGeneration: must be a positive integer.',
    );
  }

  return {
    formatVersion: 1,
    checkpointId: obj.checkpointId.toLowerCase(),
    sourceWorktreeId: obj.sourceWorktreeId.toLowerCase(),
    changeId: obj.changeId,
    revision: obj.revision.toLowerCase(),
    writerGeneration: obj.writerGeneration,
  };
}

export function encodeHandoffRef(input: Omit<HandoffRefPayload, 'formatVersion'>): string {
  const validated = validateHandoffRefPayload(
    {
      formatVersion: 1,
      ...input,
    },
    'USAGE_ERROR',
  );
  const canonical = canonicalizeJsonRfc8785(validated);
  const encoded = Buffer.from(canonical, 'utf8').toString('base64url');
  return `${HANDOFF_REF_PREFIX}${encoded}`;
}

export function decodeHandoffRef(
  handoffRef: string,
  errorCode: MissionSpecErrorCode = 'HANDOFF_CHECKPOINT_MISSING',
): HandoffRefPayload {
  const trimmed = handoffRef.trim();
  if (!trimmed.startsWith(HANDOFF_REF_PREFIX)) {
    throw new MissionSpecError(
      errorCode,
      `Malformed handoffRef "${handoffRef}": missing "${HANDOFF_REF_PREFIX}" prefix.`,
    );
  }

  const b64 = trimmed.slice(HANDOFF_REF_PREFIX.length);
  if (!b64 || !/^[A-Za-z0-9_-]+$/.test(b64)) {
    throw new MissionSpecError(
      errorCode,
      `Malformed handoffRef "${handoffRef}": invalid base64url payload.`,
    );
  }

  let decodedText: string;
  try {
    decodedText = Buffer.from(b64, 'base64url').toString('utf8');
  } catch {
    throw new MissionSpecError(
      errorCode,
      `Malformed handoffRef "${handoffRef}": unable to decode base64url payload.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = parseStrictJson(decodedText, 'handoffRef');
  } catch {
    throw new MissionSpecError(
      errorCode,
      `Malformed handoffRef "${handoffRef}": payload is not valid strict JSON.`,
    );
  }

  return validateHandoffRefPayload(parsed, errorCode);
}
