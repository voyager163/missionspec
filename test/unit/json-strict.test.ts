import { describe, expect, it } from 'vitest';
import { MissionSpecError } from '../../src/cli/errors.js';
import { parseStrictJson } from '../../src/core/json-strict.js';

describe('Strict JSON Parser (P1-T1)', () => {
  it('parses valid nested JSON objects and arrays', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      nested: { a: [1, 2, { b: 'ok' }], escaped: 'line\n"quote"' },
    });
    const parsed = parseStrictJson<{ schemaVersion: number; nested: { escaped: string } }>(raw);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.nested.escaped).toBe('line\n"quote"');
  });

  it('rejects duplicate keys at root object with DUPLICATE_JSON_KEY', () => {
    const raw = '{"schemaVersion": 1, "id": "first", "id": "second"}';
    expect(() => parseStrictJson(raw, 'change.json')).toThrowError(MissionSpecError);
    try {
      parseStrictJson(raw, 'change.json');
    } catch (err) {
      const msErr = err as MissionSpecError;
      expect(msErr.code).toBe('DUPLICATE_JSON_KEY');
      expect(msErr.exitCode).toBe(1);
      expect(msErr.path).toBe('change.json');
      expect(msErr.message).toContain('/id');
    }
  });

  it('rejects duplicate keys inside nested objects and arrays', () => {
    const raw =
      '{"schemaVersion": 1, "edits": [{"op": "add", "requirement": {"id": "R-1", "id": "R-2"}}]}';
    try {
      parseStrictJson(raw, 'requirements.json');
      expect.fail('Should have thrown DUPLICATE_JSON_KEY');
    } catch (err) {
      const msErr = err as MissionSpecError;
      expect(msErr.code).toBe('DUPLICATE_JSON_KEY');
      expect(msErr.message).toContain('/edits/0/requirement/id');
    }
  });

  it('rejects malformed JSON syntax with SCHEMA_VALIDATION_FAILED', () => {
    expect(() => parseStrictJson('{bad json', 'broken.json')).toThrowError(MissionSpecError);
    try {
      parseStrictJson('{bad json', 'broken.json');
    } catch (err) {
      const msErr = err as MissionSpecError;
      expect(msErr.code).toBe('SCHEMA_VALIDATION_FAILED');
      expect(msErr.path).toBe('broken.json');
    }
  });
});
