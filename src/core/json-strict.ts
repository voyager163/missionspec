import { MissionSpecError } from '../cli/errors.js';

function escapeJsonPointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * Scans a raw JSON string to verify that no object at any nesting level contains duplicate keys,
 * then parses with JSON.parse. Throws MissionSpecError('DUPLICATE_JSON_KEY') on duplicate keys
 * or MissionSpecError('SCHEMA_VALIDATION_FAILED') on invalid JSON syntax.
 */
export function parseStrictJson<T = unknown>(raw: string, filePath?: string): T {
  let parsed: T;
  try {
    parsed = JSON.parse(raw) as T;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new MissionSpecError('SCHEMA_VALIDATION_FAILED', `Invalid JSON syntax: ${msg}`, {
      path: filePath,
    });
  }

  let idx = 0;
  const len = raw.length;

  const skipWhitespace = () => {
    while (idx < len) {
      const ch = raw.charCodeAt(idx);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        idx++;
      } else {
        break;
      }
    }
  };

  const readString = (): string => {
    // Assumes raw[idx] === '"'
    const start = idx;
    idx++; // skip opening quote
    while (idx < len) {
      const ch = raw.charCodeAt(idx);
      if (ch === 0x5c /* '\\' */) {
        idx += 2;
        continue;
      }
      if (ch === 0x22 /* '"' */) {
        idx++;
        const slice = raw.slice(start, idx);
        return JSON.parse(slice) as string;
      }
      idx++;
    }
    return '';
  };

  const scanValue = (pointer: string): void => {
    skipWhitespace();
    if (idx >= len) {
      return;
    }
    const ch = raw.charCodeAt(idx);
    if (ch === 0x7b /* '{' */) {
      idx++;
      skipWhitespace();
      if (idx < len && raw.charCodeAt(idx) === 0x7d /* '}' */) {
        idx++;
        return;
      }
      const seenKeys = new Set<string>();
      while (idx < len) {
        skipWhitespace();
        if (raw.charCodeAt(idx) !== 0x22 /* '"' */) {
          break;
        }
        const key = readString();
        const keyPointer = `${pointer}/${escapeJsonPointerToken(key)}`;
        if (seenKeys.has(key)) {
          throw new MissionSpecError(
            'DUPLICATE_JSON_KEY',
            `Duplicate JSON object key "${key}" at ${keyPointer}`,
            { path: filePath },
          );
        }
        seenKeys.add(key);
        skipWhitespace();
        if (raw.charCodeAt(idx) === 0x3a /* ':' */) {
          idx++;
        }
        scanValue(keyPointer);
        skipWhitespace();
        if (raw.charCodeAt(idx) === 0x2c /* ',' */) {
          idx++;
          continue;
        }
        if (raw.charCodeAt(idx) === 0x7d /* '}' */) {
          idx++;
          break;
        }
        break;
      }
      return;
    }

    if (ch === 0x5b /* '[' */) {
      idx++;
      skipWhitespace();
      if (idx < len && raw.charCodeAt(idx) === 0x5d /* ']' */) {
        idx++;
        return;
      }
      let elemIdx = 0;
      while (idx < len) {
        scanValue(`${pointer}/${elemIdx}`);
        elemIdx++;
        skipWhitespace();
        if (raw.charCodeAt(idx) === 0x2c /* ',' */) {
          idx++;
          continue;
        }
        if (raw.charCodeAt(idx) === 0x5d /* ']' */) {
          idx++;
          break;
        }
        break;
      }
      return;
    }

    if (ch === 0x22 /* '"' */) {
      readString();
      return;
    }

    // Primitive literal (number, true, false, null)
    while (idx < len) {
      const c = raw.charCodeAt(idx);
      if (
        c === 0x20 ||
        c === 0x09 ||
        c === 0x0a ||
        c === 0x0d ||
        c === 0x2c ||
        c === 0x7d ||
        c === 0x5d
      ) {
        break;
      }
      idx++;
    }
  };

  scanValue('');
  return parsed;
}
