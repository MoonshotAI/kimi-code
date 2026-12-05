import { afterEach, describe, expect, it } from 'bun:test';

import type { TranscriptEntry } from '#/tui/types';
import {
  expandCutoffIndex,
  groupTurns,
  readEnvInt,
  turnsToTrim,
} from '#/tui/utils/transcript-window';

let seq = 0;
function makeEntry(
  turnId: string | undefined,
  kind: TranscriptEntry['kind'] = 'assistant',
): TranscriptEntry {
  return { id: String(++seq), kind, turnId, renderMode: 'markdown', content: '' };
}
function tool(turnId: string): TranscriptEntry {
  return makeEntry(turnId, 'tool_call');
}
function msg(turnId: string | undefined): TranscriptEntry {
  return makeEntry(turnId, 'assistant');
}

function collectTrimmedTurnIds(
  turns: readonly { entries: TranscriptEntry[] }[],
  removed: ReadonlySet<TranscriptEntry>,
): { retained: Set<string>; trimmed: Set<string> } {
  const retained = new Set<string>();
  const trimmed = new Set<string>();
  for (const turn of turns) {
    const target = turn.entries.some((entry) => removed.has(entry)) ? trimmed : retained;
    for (const entry of turn.entries) {
      if (entry.turnId !== undefined) target.add(entry.turnId);
    }
  }
  return { retained, trimmed };
}

describe('groupTurns', () => {
  it('groups consecutive entries with the same turnId', () => {
    const turns = groupTurns([msg('a'), tool('a'), msg('b')]);
    expect(turns.map((t) => t.turnId)).toEqual(['a', 'b']);
    expect(turns[0]!.entries).toHaveLength(2);
    expect(turns[1]!.entries).toHaveLength(1);
  });

  it('attaches leading undefined turnId entries to the following turn', () => {
    const turns = groupTurns([msg(undefined), tool('1'), msg('1')]);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.turnId).toBe('1');
    expect(turns[0]!.entries).toHaveLength(3);
  });

  it('attaches multiple consecutive undefined entries to the following turn', () => {
    const turns = groupTurns([msg(undefined), msg(undefined), msg('a')]);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.turnId).toBe('a');
    expect(turns[0]!.entries).toHaveLength(3);
  });

  it('makes trailing undefined entries their own turn', () => {
    const turns = groupTurns([msg('a'), msg(undefined)]);
    expect(turns).toHaveLength(2);
    expect(turns[0]!.turnId).toBe('a');
    expect(turns[1]!.turnId).toBeUndefined();
    expect(turns[1]!.entries).toHaveLength(1);
  });

  it('merges background notification turnIds into the current turn without growing turn count', () => {
    const backgroundTurnIds = new Set<string>();
    const entries: TranscriptEntry[] = [makeEntry('user-1', 'user'), msg('user-1')];
    for (let index = 1; index <= 25; index++) {
      const turnId = `bg-${index}`;
      backgroundTurnIds.add(turnId);
      entries.push(tool(turnId), msg(turnId));
    }

    const turns = groupTurns(entries, backgroundTurnIds);

    expect(turns).toHaveLength(1);
    expect(turns[0]!.turnId).toBe('user-1');
    expect(turns[0]!.entries).toHaveLength(entries.length);
    expect(turnsToTrim(turns, 15, 5).size).toBe(0);
  });

  it('attaches leading background notification entries to the following real turn', () => {
    const backgroundTurnIds = new Set(['bg-1', 'bg-2']);
    const entries = [
      msg('bg-1'),
      msg(undefined),
      tool('bg-2'),
      makeEntry('real-1', 'user'),
      msg('real-1'),
    ];

    const turns = groupTurns(entries, backgroundTurnIds);

    expect(turns).toHaveLength(1);
    expect(turns[0]!.turnId).toBe('real-1');
    expect(turns[0]!.entries).toEqual(entries);
  });

  it('collects every turnId in merged groups when trimming mixed normal and background turns', () => {
    const backgroundTurnIds = new Set(['bg-1', 'bg-2', 'bg-3']);
    const entries = [
      makeEntry('u-1', 'user'),
      msg('u-1'),
      msg('bg-1'),
      makeEntry('u-2', 'user'),
      tool('bg-2'),
      makeEntry('u-3', 'user'),
      msg('bg-3'),
    ];

    const turns = groupTurns(entries, backgroundTurnIds);
    const removed = turnsToTrim(turns, 2, 0);
    const { retained, trimmed } = collectTrimmedTurnIds(turns, removed);

    expect(turns.map((turn) => turn.turnId)).toEqual(['u-1', 'u-2', 'u-3']);
    expect([...trimmed].toSorted()).toEqual(['bg-1', 'u-1']);
    expect([...retained].toSorted()).toEqual(['bg-2', 'bg-3', 'u-2', 'u-3']);
  });
});

describe('turnsToTrim', () => {
  it('returns empty when turn count is within maxTurns', () => {
    const turns = groupTurns([msg('a'), msg('b'), msg('c')]);
    expect(turnsToTrim(turns, 5, 1).size).toBe(0);
  });

  it('does not trim within the hysteresis band', () => {
    const turns = groupTurns([msg('a'), msg('b'), msg('c')]);
    expect(turnsToTrim(turns, 2, 1).size).toBe(0);
  });

  it('trims oldest turns first', () => {
    const entries = [msg('a'), msg('b'), msg('c'), msg('d')];
    const turns = groupTurns(entries);
    const removed = turnsToTrim(turns, 2, 0);
    expect(removed.has(entries[0]!)).toBe(true);
    expect(removed.has(entries[1]!)).toBe(true);
    expect(removed.has(entries[2]!)).toBe(false);
    expect(removed.has(entries[3]!)).toBe(false);
  });

  it('never trims the most recent turn', () => {
    const entries = Array.from({ length: 200 }, () => tool('solo'));
    const turns = groupTurns(entries);
    const removed = turnsToTrim(turns, 2, 0);
    expect(removed.size).toBe(0);
  });
});

describe('readEnvInt', () => {
  const KEY = 'KIMI_CODE_TUI_TEST_INT';
  afterEach(() => {
    delete process.env[KEY];
  });

  it('returns fallback when unset', () => {
    expect(readEnvInt(KEY, 7)).toBe(7);
  });

  it('reads a valid integer', () => {
    process.env[KEY] = '42';
    expect(readEnvInt(KEY, 7)).toBe(42);
  });

  it('accepts 0', () => {
    process.env[KEY] = '0';
    expect(readEnvInt(KEY, 7)).toBe(0);
  });

  it('falls back on negative', () => {
    process.env[KEY] = '-1';
    expect(readEnvInt(KEY, 7)).toBe(7);
  });

  it('falls back on non-integer', () => {
    process.env[KEY] = 'abc';
    expect(readEnvInt(KEY, 7)).toBe(7);
  });

  it('falls back on empty/whitespace', () => {
    process.env[KEY] = '  ';
    expect(readEnvInt(KEY, 7)).toBe(7);
  });
});

describe('expandCutoffIndex', () => {
  it('starts the window at the (turns - expandTurns)-th boundary', () => {
    expect(expandCutoffIndex(20, [0, 5, 10, 15], 3)).toBe(5);
  });

  it('expands everything while there are no more turns than the window', () => {
    expect(expandCutoffIndex(20, [0, 5, 10], 3)).toBe(0);
    expect(expandCutoffIndex(20, [], 3)).toBe(0);
  });

  it('disables expanding when the window is zero', () => {
    expect(expandCutoffIndex(20, [0, 5, 10, 15], 0)).toBe(20);
  });
});
