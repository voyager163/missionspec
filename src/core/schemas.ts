import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { MissionSpecError } from '../cli/errors.js';
import { parseStrictJson } from './json-strict.js';
import type { ManagedSkillsManifest, TasksFile } from './types.js';

export const SCHEMA_NAMES = [
  'config',
  'managed-skills',
  'change',
  'canonical-spec',
  'requirements',
  'tasks',
  'approval',
  'progress',
  'evidence-attempt',
  'evidence-attestation',
  'writer',
  'grant-receipt',
  'handoffs',
  'checkpoint',
  'planning-checkpoint',
  'discovery-checkpoint',
  'pending-planning',
  'init-journal',
  'transaction-journal',
  'diagnose',
  'cli-envelope',
] as const;

export type SchemaName = (typeof SCHEMA_NAMES)[number];

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveSchemasDir(): string {
  // Works both from src/core/ (../../schemas/v1) and dist/core/ (../../schemas/v1)
  const candidate = path.resolve(__dirname, '../../schemas/v1');
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  throw new Error(`Unable to locate bundled schemas directory at ${candidate}`);
}

let cachedAjv: Ajv2020 | null = null;
const compiledValidators = new Map<SchemaName, ValidateFunction>();

function getValidator(schemaName: SchemaName): ValidateFunction {
  const existing = compiledValidators.get(schemaName);
  if (existing) {
    return existing;
  }

  if (!cachedAjv) {
    cachedAjv = new Ajv2020({
      allErrors: true,
      strict: false,
      allowUnionTypes: true,
    });
    const addFormatsFn = addFormats as unknown as (ajv: Ajv2020) => void;
    addFormatsFn(cachedAjv);
  }

  const schemaPath = path.join(resolveSchemasDir(), `${schemaName}.schema.json`);
  const schemaObj = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;
  const validate = cachedAjv.compile(schemaObj);
  compiledValidators.set(schemaName, validate);
  return validate;
}

/**
 * Checks version fields prior to full schema validation so unsupported versions deterministically
 * raise SCHEMA_UNSUPPORTED (A26) rather than generic schema validation errors.
 */
export function checkFormatVersionCompatibility(
  schemaName: SchemaName,
  data: unknown,
  filePath?: string,
): void {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return;
  }
  const obj = data as Record<string, unknown>;

  if ('schemaVersion' in obj && obj.schemaVersion !== 1) {
    throw new MissionSpecError(
      'SCHEMA_UNSUPPORTED',
      `Unsupported schemaVersion ${JSON.stringify(obj.schemaVersion)} for ${schemaName} (supported: [1])`,
      { path: filePath },
    );
  }

  if (schemaName === 'config' && 'repositoryFormatVersion' in obj && obj.repositoryFormatVersion !== 1) {
    throw new MissionSpecError(
      'SCHEMA_UNSUPPORTED',
      `Unsupported repositoryFormatVersion ${JSON.stringify(obj.repositoryFormatVersion)} (supported: [1])`,
      { path: filePath },
    );
  }

  if (
    (schemaName === 'init-journal' || schemaName === 'transaction-journal') &&
    'transactionFormatVersion' in obj &&
    obj.transactionFormatVersion !== 1
  ) {
    throw new MissionSpecError(
      'SCHEMA_UNSUPPORTED',
      `Unsupported transactionFormatVersion ${JSON.stringify(obj.transactionFormatVersion)} (supported: [1])`,
      { path: filePath },
    );
  }
}

export function validateParsedRecord<T>(
  schemaName: SchemaName,
  data: unknown,
  filePath?: string,
): T {
  checkFormatVersionCompatibility(schemaName, data, filePath);

  const validate = getValidator(schemaName);
  const ok = validate(data);
  if (!ok) {
    const firstErr = validate.errors?.[0];
    const loc = firstErr?.instancePath ? ` at ${firstErr.instancePath}` : '';
    const detail = firstErr?.message ?? 'Schema validation failed';
    throw new MissionSpecError(
      'SCHEMA_VALIDATION_FAILED',
      `Invalid ${schemaName} record${loc}: ${detail}`,
      { path: filePath },
    );
  }

  if (schemaName === 'managed-skills') {
    const manifest = data as ManagedSkillsManifest;
    const seenPaths = new Set<string>();
    for (const entry of manifest.files) {
      if (seenPaths.has(entry.path)) {
        throw new MissionSpecError(
          'SCHEMA_VALIDATION_FAILED',
          `Duplicate path "${entry.path}" in managed-skills.json`,
          { path: filePath },
        );
      }
      seenPaths.add(entry.path);
    }
  }

  if (schemaName === 'tasks') {
    const tasksFile = data as TasksFile;
    const normalizedChecks = tasksFile.checks.map((chk) => {
      if (!('runner' in chk) || chk.runner === undefined) {
        return { ...chk, runner: 'local' as const };
      }
      return chk;
    });
    return {
      ...tasksFile,
      checks: normalizedChecks,
    } as unknown as T;
  }

  return data as T;
}

export function parseAndValidateJson<T>(
  schemaName: SchemaName,
  rawJson: string,
  filePath?: string,
): T {
  const parsed = parseStrictJson(rawJson, filePath);
  return validateParsedRecord<T>(schemaName, parsed, filePath);
}
