import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTestHome, until, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { askUserQuestion, fakeModelConfig, say, withUsage } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { untilTurnEndedInWire } from './support/released-corpus';

const test = base.extend<ModelFixtures>(modelFixtures());

async function mainWire(home: TestHome, id: string): Promise<string> {
  const sessions = join(home.dataDir, 'sessions');
  for (const directory of await readdir(sessions)) {
    const wire = join(sessions, directory, id, 'agents', 'main', 'wire.jsonl');
    if (existsSync(wire)) return wire;
  }
  throw new Error('Missing main session history');
}

test('keeps the pending correction across a crash during a question, a smaller window and another restart', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('compaction-crash');
  const correction = 'Keep the report local. Do not upload it.';
  const summary = 'A report has been drafted.';
  const start = () => KapProcess.start({ home });
  try {
    await writeKimiConfig(home.dataDir, { ...fakeModelConfig(model, { maxContextSize: 262_144 }), promptPrediction: { enabled: false } });
    const first = await start();
    let id: string;
    let wire: string;
    try {
      id = (await first.createSession()).id;
      model.script(
        withUsage({ input: 120_000, cacheRead: 0, output: 6 }, say('Draft prepared.')),
        askUserQuestion({ questions: [{ question: 'Where should I save it?', header: 'Storage', options: [{ label: 'Local' }, { label: 'Cloud' }], multi_select: false }] }),
      );
      await first.prompt(id, 'Prepare a report.');
      await first.waitIdle(id);
      wire = await mainWire(home, id);
      await untilTurnEndedInWire(wire, 'draft', (await first.turns(id)).at(-1)?.['turn_number']);
      await first.prompt(id, 'Ask about storage.');
      expect(await first.waitForInteraction(id)).toMatchObject({ tool_call_id: model.callId(1, 0) });
      await until('the pending question is on disk before the crash', async () => (await readFile(wire, 'utf8')).trimEnd().split('\n').some(line => {
        const record = JSON.parse(line) as { event?: { type?: string; name?: string } };
        return record.event?.type === 'tool.call' && record.event.name === 'AskUserQuestion';
      }));
    } finally {
      await first.crash();
    }

    await writeKimiConfig(home.dataDir, { ...fakeModelConfig(model, { maxContextSize: 131_072 }), promptPrediction: { enabled: false } });
    model.lane('compaction').script(say(summary));
    model.script(say('Staying local.'), say('Saved locally.'));
    const second = await start();
    try {
      expect((await second.turns(id)).at(-1)?.['outcome']).toBe('interrupted');
      await second.prompt(id, correction);
      await second.waitIdle(id);
      expect(model.requests('compaction')).toHaveLength(1);
      expect(model.requests('compaction')[0]!.rawBody.includes(correction)).toBe(false);
      await untilTurnEndedInWire(wire, 'correction', (await second.turns(id)).at(-1)?.['turn_number']);
    } finally {
      await second.close();
    }

    const third = await start();
    try {
      await third.prompt(id, 'Where was it saved?');
      await third.waitIdle(id);
      expect((await third.turns(id)).at(-1)?.['outcome']).toBe('completed');
    } finally {
      await third.close();
    }
    const requests = model.requests('main');
    expect(requests).toHaveLength(4);
    for (const request of requests.slice(2)) {
      expect(request.texts('user').filter(text => text === correction), '修正只保留一次').toEqual([correction]);
      expect(request.rawBody.split(summary)).toHaveLength(2);
    }
    expect(requests[3]!.texts('assistant')).toContain('Staying local.');
    const summaryMessages = model.requests('compaction')[0]!.view.messages;
    const questionId = model.callId(1, 0);
    expect(summaryMessages.flatMap(message => message.calls)).toEqual([]);
    expect(summaryMessages.filter(message => message.role === 'tool')).toEqual([]);
    for (const request of requests.slice(2)) {
      expect(request.view.messages.flatMap(message => message.calls)).toMatchObject([{ name: 'AskUserQuestion', id: questionId }]);
      expect(request.view.messages.filter(message => message.role === 'tool')).toMatchObject([{ callId: questionId }]);
      expect(request.texts('user').filter(text => text === 'Ask about storage.')).toHaveLength(1);
    }
    const entries = model.promptCache().filter(entry => entry.role === 'main' || entry.role === 'compaction');
    expect(entries.map(entry => entry.role)).toEqual(['main', 'main', 'compaction', 'main', 'main']);
    expect(entries.map(entry => entry.baseline)).toEqual([undefined, entries[0]!.request, entries[1]!.request, entries[1]!.request, entries[3]!.request]);
    expect(entries.map(entry => entry.break?.part)).toEqual([undefined, undefined, undefined, 'history', undefined]);
  } finally {
    await home.remove();
  }
});
