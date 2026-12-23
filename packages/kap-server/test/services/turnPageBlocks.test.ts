import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';
import { expect, it } from 'vitest';

import { ConversationWindow } from '../../src/services/conversation/conversationWindow';
import { TurnPageStore } from '../../src/services/conversation/turnPageStore';

it('keeps byte ranges intact while concurrent readers evict large pages', async ({ onTestFinished }) => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'turn-blocks-'));
  onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));
  const files = (await new TurnPageStore({ cacheDir }).open('session', 'main', false))!;
  const prefix = '大'.repeat(200_000);
  const start = Buffer.byteLength(prefix);
  const labels = Array.from({ length: 10 }, (_, i) => `轮次 ${i}𝄞`);
  const hashes = await Promise.all(labels.map(label => files.put(prefix + label + '\n')));
  const read = (hash: string) => files.slice(hash, start, start + Buffer.byteLength(labels[0]!));
  for (const hash of hashes) await read(hash);
  expect(await Promise.all(hashes.map(read))).toEqual(labels);
});

it.for([false, true])('reads adjacent multilingual turns and replays a damaged UTF-8 page (damaged=%s)', async (damaged, { onTestFinished }) => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'turn-blocks-'));
  onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));
  const texts = Array.from({ length: 25 }, (_, i) => `轮次 ${i}\n𝄞é\uFFFD`);
  const records = texts.flatMap((text, turnId): WireRecord[] => [
    { type: 'turn.prompt', turnId, promptId: `p${turnId}`, origin: { kind: 'user' }, input: [] },
    { type: 'context.append_message', message: { role: 'user', id: `p${turnId}`, origin: { kind: 'user' }, content: [{ type: 'text', text }] } },
    { type: 'turn.ended', turnId, reason: 'completed' },
  ]);
  let streams = 0;
  const window = await ConversationWindow.restore(new TurnPageStore({ cacheDir }), {
    sessionId: 'session', agentId: 'main', branch: 'active', generation: 'file', wireVersion: '1',
    throughSeq: records.length, debug: false, local: true, isCurrent: () => true,
    async *stream() {
      streams++;
      for (const [index, record] of records.entries()) yield { record: { time: 0, ...record }, line: index + 1 };
    },
  });
  if (damaged) {
    for (const path of await readdir(cacheDir, { recursive: true })) {
      if (!path.endsWith('.page')) continue;
      const file = join(cacheDir, path);
      const bytes = await readFile(file);
      const offset = bytes.indexOf('\uFFFD');
      if (offset <= 0) throw new Error('Expected a replacement character inside the page');
      await writeFile(file, Buffer.concat([bytes.subarray(0, offset), Buffer.from([0xff]), bytes.subarray(offset + 3)]));
    }
  }
  const page = await window.page(5, 5);
  expect(page.turns.map(turn => turn.items[0])).toMatchObject(texts.slice(0, 5).map(text => ({ type: 'user_message', text })));
  expect(streams).toBe(damaged ? 2 : 1);
});
