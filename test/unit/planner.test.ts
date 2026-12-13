import { describe, expect, it } from 'vitest';
import {
  canonicalizeJsonRfc8785,
  normalizeMarkdownLf,
  validateTaskGraph,
} from '../../src/index.js';

describe('RFC 8785 JCS Canonicalizer & Pure Task Graph Planner (P1-T6)', () => {
  it('canonicalizes JSON according to RFC 8785 (key sorting, -0 normalization, control escapes)', () => {
    const objA = {
      b: [1, -0, true, null],
      a: 'line1\nline2\t"quote"\\slash\u0001',
    };
    const objB = {
      a: 'line1\nline2\t"quote"\\slash\u0001',
      b: [1, 0, true, null],
    };
    expect(canonicalizeJsonRfc8785(objA)).toBe(canonicalizeJsonRfc8785(objB));
    expect(canonicalizeJsonRfc8785(objA)).toBe(
      '{"a":"line1\\nline2\\t\\"quote\\"\\\\slash\\u0001","b":[1,0,true,null]}',
    );
  });

  it('normalizes CRLF and CR line endings in Markdown to LF', () => {
    expect(normalizeMarkdownLf('# Title\r\n\r\nParagraph\rEnd')).toBe(
      '# Title\n\nParagraph\nEnd',
    );
  });

  it('orders ready tasks deterministically by declaration order and catches disconnected cycles', () => {
    const t1 = 'T-11111111-1111-4111-8111-111111111111';
    const t2 = 'T-22222222-2222-4222-8222-222222222222';
    const t3 = 'T-33333333-3333-4333-8333-333333333333';
    const t4 = 'T-44444444-4444-4444-8444-444444444444';

    // Valid DAG: t3 declared before t2, both depend on t1 -> t1, then t3, then t2
    const validRes = validateTaskGraph(
      [
        { id: t1, title: 'First', criteria: [], dependsOn: [], infrastructureReason: 'Setup' },
        { id: t3, title: 'Third', criteria: [], dependsOn: [t1], infrastructureReason: 'Step A' },
        { id: t2, title: 'Second', criteria: [], dependsOn: [t1], infrastructureReason: 'Step B' },
      ],
      'tasks.json',
    );
    expect(validRes.findings).toEqual([]);
    expect(validRes.orderedTaskIds).toEqual([t1, t3, t2]);

    // Disconnected cycle: t1 is valid root, while t2 <-> t4 form a disconnected cycle
    const cycleRes = validateTaskGraph(
      [
        { id: t1, title: 'Valid root', criteria: [], dependsOn: [], infrastructureReason: 'Root' },
        { id: t2, title: 'Cycle A', criteria: [], dependsOn: [t4], infrastructureReason: 'A' },
        { id: t4, title: 'Cycle B', criteria: [], dependsOn: [t2], infrastructureReason: 'B' },
      ],
      'tasks.json',
    );
    expect(cycleRes.cycleTaskIds).toEqual([t2, t4]);
    expect(cycleRes.findings[0]?.code).toBe('TASK_GRAPH_CYCLE');
  });
});
