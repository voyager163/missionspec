import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseStrictJson } from './json-strict.js';
import { sha256Hex } from './record-store.js';
import { validateParsedRecord } from './schemas.js';
import type { CanonicalRequirement } from './types.js';

/**
 * Serializes a JSON value according to RFC 8785 (JSON Canonicalization Scheme / JCS).
 */
export function canonicalizeJsonRfc8785(value: unknown): string {
  if (value === null || typeof value === 'boolean') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('RFC 8785 does not permit NaN or Infinity in JSON numbers.');
    }
    if (Object.is(value, -0)) {
      return '0';
    }
    return Number(value).toString();
  }

  if (typeof value === 'string') {
    let out = '"';
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) {
          throw new TypeError('RFC 8785 rejects unpaired high UTF-16 surrogate in JSON string.');
        }
        out += value[i]! + value[i + 1]!;
        i++;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        throw new TypeError('RFC 8785 rejects unpaired low UTF-16 surrogate in JSON string.');
      }
      if (code === 0x08) {
        out += '\\b';
      } else if (code === 0x09) {
        out += '\\t';
      } else if (code === 0x0a) {
        out += '\\n';
      } else if (code === 0x0c) {
        out += '\\f';
      } else if (code === 0x0d) {
        out += '\\r';
      } else if (code === 0x22) {
        out += '\\"';
      } else if (code === 0x5c) {
        out += '\\\\';
      } else if (code < 0x20) {
        out += `\\u${code.toString(16).padStart(4, '0')}`;
      } else {
        out += value[i];
      }
    }
    out += '"';
    return out;
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalizeJsonRfc8785(item));
    return `[${items.join(',')}]`;
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    // RFC 8785 §3.2.3: Sort object keys lexicographically by UTF-16 code units
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const pairs = keys.map(
      (k) => `${canonicalizeJsonRfc8785(k)}:${canonicalizeJsonRfc8785(obj[k])}`,
    );
    return `{${pairs.join(',')}}`;
  }

  throw new TypeError(`Unsupported value type in RFC 8785 canonicalizer: ${typeof value}`);
}

export function normalizeMarkdownLf(content: string): string {
  return content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function computeRequirementDigest(req: CanonicalRequirement): string {
  const normalized: CanonicalRequirement = {
    id: req.id,
    title: req.title,
    statement: req.statement,
    criteria: req.criteria.map((c) => ({
      id: c.id,
      description: c.description,
      evidenceMode: c.evidenceMode,
      ...(c.journeyRefs && c.journeyRefs.length > 0 ? { journeyRefs: c.journeyRefs } : {}),
    })),
  };
  return sha256Hex(Buffer.from(canonicalizeJsonRfc8785(normalized), 'utf8'));
}

export interface ManifestFileEntry {
  path: 'change.json' | 'design.md' | 'proposal.md' | 'requirements.json' | 'tasks.json';
  state: 'present' | 'absent';
  mode: 'jcs' | 'markdown-lf' | 'none' | 'invalid-json-raw';
  sha256: string | null;
}

export interface PlanDigestResult {
  revision: string | null; // 64-char hex when all required files exist and validate
  draftDigest: string;     // Always computable for A36 planning checkpoints
  manifest: ManifestFileEntry[];
  isCompleteAndValid: boolean;
}

const PLAN_HASHED_FILES: ReadonlyArray<{
  path: ManifestFileEntry['path'];
  kind: 'json' | 'markdown';
  schemaName?: 'change' | 'requirements' | 'tasks';
  optional: boolean;
}> = [
  { path: 'change.json', kind: 'json', schemaName: 'change', optional: false },
  { path: 'design.md', kind: 'markdown', optional: true },
  { path: 'proposal.md', kind: 'markdown', optional: false },
  { path: 'requirements.json', kind: 'json', schemaName: 'requirements', optional: false },
  { path: 'tasks.json', kind: 'json', schemaName: 'tasks', optional: false },
];

export function computeChangeDigests(changeDirAbs: string): PlanDigestResult {
  const manifest: ManifestFileEntry[] = [];
  let isCompleteAndValid = true;

  for (const spec of PLAN_HASHED_FILES) {
    const fileAbs = path.join(changeDirAbs, spec.path);
    if (fs.existsSync(fileAbs) && fs.lstatSync(fileAbs).isSymbolicLink()) {
      isCompleteAndValid = false;
      manifest.push({
        path: spec.path,
        state: 'absent',
        mode: 'none',
        sha256: null,
      });
      continue;
    }
    if (!fs.existsSync(fileAbs)) {
      manifest.push({
        path: spec.path,
        state: 'absent',
        mode: 'none',
        sha256: null,
      });
      if (!spec.optional) {
        isCompleteAndValid = false;
      }
      continue;
    }

    if (spec.kind === 'markdown') {
      const rawText = fs.readFileSync(fileAbs, 'utf8');
      const normalized = normalizeMarkdownLf(rawText);
      if (!spec.optional && normalized.trim().length === 0) {
        isCompleteAndValid = false;
      }
      manifest.push({
        path: spec.path,
        state: 'present',
        mode: 'markdown-lf',
        sha256: sha256Hex(Buffer.from(normalized, 'utf8')),
      });
      continue;
    }

    // JSON file
    const rawBytes = fs.readFileSync(fileAbs);
    try {
      const rawText = rawBytes.toString('utf8');
      const parsed = parseStrictJson(rawText, spec.path);
      if (spec.schemaName) {
        // Validate against schema; note we pass a deep clone so in-memory normalization
        // (such as tasks.checks[].runner = 'local') never mutates `parsed` before RFC 8785 hashing!
        validateParsedRecord(
          spec.schemaName,
           structuredClone(parsed),
          spec.path,
        );
      }
      const canonical = canonicalizeJsonRfc8785(parsed);
      manifest.push({
        path: spec.path,
        state: 'present',
        mode: 'jcs',
        sha256: sha256Hex(Buffer.from(canonical, 'utf8')),
      });
    } catch {
      isCompleteAndValid = false;
      manifest.push({
        path: spec.path,
        state: 'present',
        mode: 'invalid-json-raw',
        sha256: sha256Hex(rawBytes),
      });
    }
  }

  const canonicalManifest = canonicalizeJsonRfc8785({
    schemaVersion: 1,
    files: manifest,
  });
  const digestHex = sha256Hex(Buffer.from(canonicalManifest, 'utf8'));

  return {
    revision: isCompleteAndValid ? digestHex : null,
    draftDigest: isCompleteAndValid ? digestHex : `draft-incomplete:${digestHex}`,
    manifest,
    isCompleteAndValid,
  };
}
