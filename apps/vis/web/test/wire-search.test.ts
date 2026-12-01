import { describe, expect, it } from 'bun:test';

import { buildWireSearchIndex, filterWireEntries } from '../src/components/wire/search';
import type { WireEntry } from '../src/types';

function entry(lineNo: number, data: Record<string, unknown>): WireEntry {
  return { lineNo, data, raw: {} } as unknown as WireEntry;
}

const entries: WireEntry[] = [
  entry(1, {
    type: 'context.append_message',
    message: { role: 'user', content: [{ type: 'text', text: 'Deploy the Service' }] },
  }),
  entry(2, {
    type: 'context.append_loop_event',
    event: { type: 'tool.call', toolCallId: 'c1', name: 'Bash' },
  }),
  entry(3, {
    type: 'context.append_loop_event',
    event: { type: 'tool.result', toolCallId: 'c1', result: { output: 'exit 0' } },
  }),
];

function naiveFilter(all: readonly WireEntry[], search: string): WireEntry[] {
  if (search.length === 0) return [...all];
  const needle = search.toLowerCase();
  return all.filter(
    (e) =>
      e.data.type.toLowerCase().includes(needle) ||
      JSON.stringify(e.data).toLowerCase().includes(needle),
  );
}

describe('wire search index', () => {
  it('matches a per-record JSON.stringify filter for every needle', () => {
    const index = buildWireSearchIndex(entries);

    for (const search of ['', 'tool.result', 'deploy', 'EXIT', 'c1', 'nothing-here']) {
      expect(filterWireEntries(entries, index, search).map((e) => e.lineNo)).toEqual(
        naiveFilter(entries, search).map((e) => e.lineNo),
      );
    }
  });

  it('builds the index once and never re-stringifies while filtering', () => {
    let reads = 0;
    const tracked = entry(4, { type: 'probe.record' });
    Object.defineProperty(tracked.data, 'payload', {
      enumerable: true,
      get() {
        reads += 1;
        return 'needle-probe';
      },
    });
    const all = [...entries, tracked];

    const index = buildWireSearchIndex(all);
    expect(reads).toBe(1);

    const afterBuild = reads;
    expect(filterWireEntries(all, index, 'tool').map((e) => e.lineNo)).toEqual([2, 3]);
    expect(filterWireEntries(all, index, 'needle-probe').map((e) => e.lineNo)).toEqual([4]);
    expect(filterWireEntries(all, index, 'deploy').map((e) => e.lineNo)).toEqual([1]);
    expect(reads).toBe(afterBuild);
  });
});
