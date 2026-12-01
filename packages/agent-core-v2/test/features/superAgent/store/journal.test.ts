import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  appendJournalEvent,
  decodeJournalLine,
  readJournal,
  truncateJournal,
  type JournalEvent,
} from '#/features/superAgent/store/journal';

const dirs: string[] = [];

async function journalPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'superagent-journal-'));
  dirs.push(dir);
  return join(dir, 'events.jsonl');
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function event(seq: number): JournalEvent {
  return { seq, at: seq * 1_000, type: `event-${String(seq)}`, payload: { seq } };
}

function line(seq: number): string {
  return `${JSON.stringify(event(seq))}\n`;
}

describe('journal framing', () => {
  it('accepts a well-formed frame and rejects malformed or out-of-order ones', () => {
    expect(decodeJournalLine(JSON.stringify(event(2)), 1)).toEqual(event(2));
    expect(decodeJournalLine(JSON.stringify(event(1)), 1)).toBeUndefined();
    expect(decodeJournalLine('not json', 0)).toBeUndefined();
    expect(decodeJournalLine(JSON.stringify({ ...event(2), payload: 'x' }), 0)).toBeUndefined();
    expect(decodeJournalLine(JSON.stringify({ ...event(2), type: '' }), 0)).toBeUndefined();
    expect(decodeJournalLine(JSON.stringify({ ...event(2), at: null }), 0)).toBeUndefined();
  });

  it('treats a missing journal as empty', async () => {
    const path = await journalPath();
    const replay = await readJournal(path, 0);
    expect(replay).toEqual({ events: [], validBytes: 0, tailSeq: 0, tornTail: false });
  });

  it('returns only frames after the requested sequence', async () => {
    const path = await journalPath();
    await appendJournalEvent(path, event(1));
    await appendJournalEvent(path, event(2));
    await appendJournalEvent(path, event(3));

    const replay = await readJournal(path, 1);

    expect(replay.events.map((entry) => entry.seq)).toEqual([2, 3]);
    expect(replay.tailSeq).toBe(3);
    expect(replay.tornTail).toBe(false);
  });

  it('reports a torn tail without failing and truncates to the last valid frame', async () => {
    const path = await journalPath();
    const valid = line(1);
    await writeFile(path, `${valid}{"seq":2,"at":`);

    const replay = await readJournal(path, 0);

    expect(replay.events.map((entry) => entry.seq)).toEqual([1]);
    expect(replay.tornTail).toBe(true);
    expect(replay.validBytes).toBe(valid.length);

    await truncateJournal(path, replay.validBytes);
    const healed = await readJournal(path, 0);
    expect(healed.tornTail).toBe(false);
    expect(healed.events.map((entry) => entry.seq)).toEqual([1]);
  });

  it('stops at the first invalid frame in the middle of the journal', async () => {
    const path = await journalPath();
    await writeFile(path, `${line(1)}{"seq":2 garbage\n${line(3)}`);

    const replay = await readJournal(path, 0);

    expect(replay.events.map((entry) => entry.seq)).toEqual([1]);
    expect(replay.tornTail).toBe(true);
  });

  it('treats a final frame without a trailing newline as incomplete', async () => {
    const path = await journalPath();
    await writeFile(path, `${line(1)}${JSON.stringify(event(2))}`);

    const replay = await readJournal(path, 0);

    expect(replay.events.map((entry) => entry.seq)).toEqual([1]);
    expect(replay.tornTail).toBe(true);
    expect(replay.tailSeq).toBe(1);
  });
});

describe('journal writes', () => {
  it('appends one JSON object per line', async () => {
    const path = await journalPath();
    await appendJournalEvent(path, event(1));
    await appendJournalEvent(path, event(2));

    const replay = await readJournal(path, 0);

    expect(replay.events).toEqual([event(1), event(2)]);
  });
});
