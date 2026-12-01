import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { isSafeCronId, listCronTasks } from '../../src/lib/cron-store';
import { buildSessionFixture } from '../fixtures/build';

async function writeCron(sessionDir: string, fileName: string, body: unknown): Promise<void> {
  const dir = join(sessionDir, 'cron');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, fileName), JSON.stringify(body));
}

describe('cron-store', () => {
  let cleanup: (() => Promise<void>) | null = null;
  afterEach(async () => {
    if (cleanup) await cleanup();
    cleanup = null;
  });

  it('lists valid cron tasks sorted by creation time', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    await writeCron(sessionDir, 'a1b2c3d4.json', {
      id: 'a1b2c3d4',
      cron: '0 9 * * *',
      prompt: 'daily standup',
      createdAt: 2000,
      recurring: true,
      lastFiredAt: 5000,
    });
    await writeCron(sessionDir, 'beefbeef.json', {
      id: 'beefbeef',
      cron: '*/5 * * * *',
      prompt: 'poll ci',
      createdAt: 1000,
      recurring: false,
    });

    const cron = await listCronTasks(sessionDir);
    expect(cron.map((t) => t.id)).toEqual(['beefbeef', 'a1b2c3d4']);
    expect(cron[1]).toMatchObject({
      cron: '0 9 * * *',
      prompt: 'daily standup',
      recurring: true,
      lastFiredAt: 5000,
    });
  });

  it('skips bad ids, corrupt json, and records missing required fields', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    await writeCron(sessionDir, 'NOTHEX12.json', {
      id: 'NOTHEX12',
      cron: 'x',
      prompt: 'p',
      createdAt: 1,
    });
    await mkdir(join(sessionDir, 'cron'), { recursive: true });
    await writeFile(join(sessionDir, 'cron', 'deadbeef.json'), '{ broken');
    await writeCron(sessionDir, 'cafecafe.json', { id: 'cafecafe', cron: '* * * * *' });
    expect(await listCronTasks(sessionDir)).toEqual([]);
  });

  it('returns [] when there is no cron directory', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    expect(await listCronTasks(sessionDir)).toEqual([]);
  });

  it('isSafeCronId accepts 8-hex and ULID ids (mirrors the engine regex)', () => {
    expect(isSafeCronId('a1b2c3d4')).toBe(true);
    expect(isSafeCronId('deadbeef')).toBe(true);
    expect(isSafeCronId('DEADBEEF')).toBe(true);
    expect(isSafeCronId('01ARZ3NDEKTSV4RRFFQ69G5FAV')).toBe(true);
    expect(isSafeCronId('abc')).toBe(false);
    expect(isSafeCronId('01ARZ3NDEKTSV4RRFFQ69G5FAO')).toBe(false);
    expect(isSafeCronId('../escape')).toBe(false);
  });

  it('folds cron records from wire.jsonl (v2 layout)', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const taskA = {
      id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      cron: '*/10 * * * *',
      prompt: 'wire task a',
      createdAt: 3000,
      recurring: true,
    };
    const taskB = {
      id: '01ARZ3NDEKTSV4RRFFQ69G5FB0',
      cron: '0 8 * * *',
      prompt: 'wire task b',
      createdAt: 4000,
    };
    const lines = [
      JSON.stringify({ type: 'metadata', protocol_version: '1.5', created_at: 1 }),
      JSON.stringify({ type: 'cron.add', agentId: 'main', task: taskA, time: 10 }),
      JSON.stringify({ type: 'cron.add', agentId: 'main', task: taskB, time: 11 }),
      JSON.stringify({
        type: 'cron.cursor',
        agentId: 'main',
        id: taskA.id,
        lastFiredAt: 9000,
        time: 12,
      }),
      JSON.stringify({ type: 'cron.delete', agentId: 'main', ids: [taskB.id], time: 13 }),
    ];
    await writeFile(join(sessionDir, 'wire.jsonl'), lines.join('\n') + '\n');

    const cron = await listCronTasks(sessionDir);
    expect(cron).toHaveLength(1);
    expect(cron[0]).toMatchObject({ ...taskA, lastFiredAt: 9000 });
  });

  it('lets wire records win over legacy cron files for the same id', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    await writeCron(sessionDir, 'a1b2c3d4.json', {
      id: 'a1b2c3d4',
      cron: '0 9 * * *',
      prompt: 'file version',
      createdAt: 1000,
    });
    const lines = [
      JSON.stringify({ type: 'metadata', protocol_version: '1.5', created_at: 1 }),
      JSON.stringify({
        type: 'cron.add',
        agentId: 'main',
        task: { id: 'a1b2c3d4', cron: '0 10 * * *', prompt: 'wire version', createdAt: 1000 },
        time: 10,
      }),
    ];
    await writeFile(join(sessionDir, 'wire.jsonl'), lines.join('\n') + '\n');

    const cron = await listCronTasks(sessionDir);
    expect(cron).toHaveLength(1);
    expect(cron[0]).toMatchObject({ cron: '0 10 * * *', prompt: 'wire version' });
  });

  it('treats a missing or unreadable wire.jsonl as no records', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    await writeCron(sessionDir, 'a1b2c3d4.json', {
      id: 'a1b2c3d4',
      cron: '0 9 * * *',
      prompt: 'only files',
      createdAt: 1000,
    });
    expect((await listCronTasks(sessionDir)).map((t) => t.id)).toEqual(['a1b2c3d4']);
  });

  it('ignores malformed cron.delete / cron.cursor payloads instead of throwing', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const lines = [
      JSON.stringify({ type: 'metadata', protocol_version: '1.5', created_at: 1 }),
      JSON.stringify({
        type: 'cron.add',
        agentId: 'main',
        task: { id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', cron: '* * * * *', prompt: 'p', createdAt: 1 },
        time: 2,
      }),
      '{"type":"cron.delete","agentId":"main","ids":"not-an-array","time":3}',
      '{"type":"cron.cursor","agentId":"main","id":42,"lastFiredAt":"soon","time":4}',
    ];
    await writeFile(join(sessionDir, 'wire.jsonl'), lines.join('\n') + '\n');

    const cron = await listCronTasks(sessionDir);
    expect(cron.map((t) => t.id)).toEqual(['01ARZ3NDEKTSV4RRFFQ69G5FAV']);
  });

  it('folds cron records out of a wire without parsing the non-cron lines', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const task = { id: 'a1b2c3d4', cron: '0 9 * * *', prompt: 'daily', createdAt: 1000 };
    // A large non-cron body: the fold must not materialize the whole wire.
    const filler = JSON.stringify({
      type: 'turn.prompt',
      input: [{ type: 'text', text: 'x'.repeat(200_000) }],
      origin: { kind: 'user' },
      time: 1,
    });
    const lines = [
      JSON.stringify({ type: 'metadata', protocol_version: '1.5', created_at: 1 }),
      filler,
      // Mentions `cron.` in a payload but is not a cron record — must not fold.
      JSON.stringify({
        type: 'context.append_message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'please cron.add something' }],
          toolCalls: [],
        },
        time: 2,
      }),
      JSON.stringify({ type: 'cron.add', agentId: 'main', task, time: 3 }),
      filler,
      JSON.stringify({ type: 'cron.cursor', agentId: 'main', id: task.id, lastFiredAt: 77, time: 4 }),
    ];
    await writeFile(join(sessionDir, 'wire.jsonl'), lines.join('\n') + '\n');

    const cron = await listCronTasks(sessionDir);
    expect(cron).toHaveLength(1);
    expect(cron[0]).toMatchObject({ ...task, lastFiredAt: 77 });
  });

  it('folds cron records from a wire with no metadata header', async () => {
    const { sessionDir, cleanup: c } = await buildSessionFixture('sample-main');
    cleanup = c;
    const task = { id: 'beefbeef', cron: '* * * * *', prompt: 'p', createdAt: 5 };
    await writeFile(
      join(sessionDir, 'wire.jsonl'),
      JSON.stringify({ type: 'cron.add', agentId: 'main', task, time: 1 }) + '\n',
    );

    expect(await listCronTasks(sessionDir)).toEqual([task]);
  });
});
