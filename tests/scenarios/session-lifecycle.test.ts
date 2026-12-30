import { globSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, LONG_SESSION_NOTES, longSessionTurn, runTurns } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, say, withoutReminders } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';
import { withoutThinkingTime } from './support/turns';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());
const processTest = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

processTest('continues after a crash at the second approval without repeating an earlier write or approving the pending one', { timeout: 90_000 }, async ({ testHome, model }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...{ ...fakeModelConfig(model, { type: 'openai' }), defaultPermissionMode: 'manual' }, promptPrediction: { enabled: false } });
  const file = join(testHome.workspace, 'entries.txt');
  const prompt = 'Append the receipt and then the delivery.';
  const receipt = bash("printf 'receipt\\n' >> entries.txt; cat entries.txt");
  const delivery = "printf 'delivery\\n' >> entries.txt; cat entries.txt";
  model.script(receipt, bash(delivery), bash(delivery), say('Both entries are recorded.'));
  const server = await KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
  try {
    const { id } = await server.createSession();
    await server.prompt(id, prompt);
    const first = await server.waitForInteraction(id);
    expect(first).toMatchObject({ kind: 'approval', tool_call_id: model.callId(0, 0) });
    const approve = { kind: 'approval', decision: 'approved' } as const;
    await server.answer(id, first.interaction_id, approve);
    const pending = await server.waitForInteraction(id);
    expect(pending).toMatchObject({ kind: 'approval', tool_call_id: model.callId(1, 0) });
    expect(await readFile(file, 'utf8')).toBe('receipt\n');
    const journals = globSync(`sessions/*/${id}/agents/main/wire.jsonl`, { cwd: testHome.dataDir });
    expect(journals).toHaveLength(1);
    await until('the pending approval to reach the journal', async () => {
      const lines = (await readFile(join(testHome.dataDir, journals[0]!), 'utf8')).split('\n');
      return lines.slice(0, -1).some(line => {
        const record = JSON.parse(line) as { type: string; id?: string; toolCallId?: string };
        return record.type === 'interaction.request' && record.id === pending.interaction_id && record.toolCallId === pending.tool_call_id;
      });
    });

    const pid = server.pid;
    await server.restart('crash');
    expect(server.pid).not.toBe(pid);
    const socket = await server.connect();
    await socket.subscribe(id);
    const restored = socket.turns(id);
    expect(restored).toMatchObject([{ outcome: 'interrupted' }]);
    expect(restored[0]!.items.filter(item => item.type === 'tool_call')).toMatchObject([
      { item_id: first.tool_call_id, outcome: 'completed', output: 'receipt\n' },
      { item_id: pending.tool_call_id, outcome: 'interrupted' },
    ]);
    expect(await server.session(id)).toMatchObject({ pending_interaction: 'none', activity: 'idle' });
    expect(await server.interactions(id)).toEqual([]);
    expect(model.requests('main')).toHaveLength(2);
    expect(await readFile(file, 'utf8')).toBe('receipt\n');

    const resume = () => server.rest.post(`/api/v1/sessions/${id}:continue`, {});
    await expect(resume()).resolves.toEqual({ continued: true });
    const retry = await server.waitForInteraction(id);
    expect(retry).toMatchObject({ kind: 'approval', tool_call_id: model.callId(2, 0) });
    expect(retry.interaction_id).not.toBe(pending.interaction_id);
    expect(await readFile(file, 'utf8')).toBe('receipt\n');
    const resumed = model.request(2);
    expect(resumed.texts('user').map(withoutReminders).filter(Boolean)).toEqual([prompt]);
    expect(resumed.view.messages.filter(m => m.role === 'tool')).toEqual([
      expect.objectContaining({ callId: first.tool_call_id, text: expect.stringMatching(/\nreceipt\n$/) }),
    ]);
    await server.answer(id, retry.interaction_id, approve);
    expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
    expect(await readFile(file, 'utf8')).toBe('receipt\ndelivery\n');
    await expect(resume()).rejects.toMatchObject({ code: 40940 });
    expect(model.requests('main')).toHaveLength(4);
    expect((await server.turns(id)).map(turn => turn['outcome'])).toEqual(['interrupted', 'completed']);
  } finally {
    await server.close();
  }
});

test('keeps the original instruction, latest summary and subsequent tool result through two compactions and a restart', { timeout: 90_000 }, async ({ kap, model }) => {
  const { id } = await kap.createSession();
  const notes = join(kap.home.workspace, LONG_SESSION_NOTES);
  const draft = 'Draft itinerary: travel via Norwich.';
  const final = 'Updated itinerary: travel via York instead.';
  model.lane('compaction').script(say(draft), say(final));
  for (const [from, to, content] of [[1, 12, 'Draft station: Norwich'], [13, 24, 'Final station: York']] as const) {
    await writeFile(notes, content);
    await runTurns(kap, model, { sessionId: id, from, to });
    await kap.compact(id);
    await kap.waitIdle(id);
  }
  const summaries = model.requests('compaction');
  expect(summaries).toHaveLength(2);
  expect(summaries[0]!.texts('tool').join('\n')).toContain('Draft station: Norwich');
  expect(summaries[1]!.texts('user').join('\n').split(draft)).toHaveLength(2);
  expect(summaries[1]!.texts('tool').join('\n')).toContain('Final station: York');
  expect(summaries[1]!.texts('tool').join('\n')).not.toContain('Draft station: Norwich');

  await writeFile(notes, 'Platform 8');
  await runTurns(kap, model, { sessionId: id, from: 25, to: 25 });
  const results = model.requests('main').at(-1)!.view.messages.filter(m => m.role === 'tool');
  expect(results).toEqual([expect.objectContaining({ text: expect.stringContaining('Platform 8') })]);
  const history = await kap.turns(id);
  expect(history.filter(turn => turn['kind'] === 'agent')).toHaveLength(25);
  expect(history.filter(turn => turn['kind'] === 'system')).toHaveLength(2);
  await kap.restart();
  expect(withoutThinkingTime(await kap.turns(id))).toEqual(withoutThinkingTime(history));
  const followUp = 'Which platform should I head to?';
  model.script(say('Use the current platform.'));
  await kap.prompt(id, followUp);
  await kap.waitIdle(id);
  const resumed = model.requests('main').at(-1)!;
  const user = resumed.texts('user');
  expect(user.filter(text => text === longSessionTurn(25).prompt)).toHaveLength(1);
  expect(resumed.texts('assistant').filter(Boolean)).toEqual(['Turn 24: next comes turn 25.', 'Turn 25: next comes turn 26.']);
  expect(user.filter(text => text === longSessionTurn(1).prompt)).toHaveLength(1);
  expect(user.join('\n').split(final)).toHaveLength(2);
  expect(user.join('\n')).not.toContain(draft);
  expect(resumed.view.messages.filter(m => m.role === 'tool')).toEqual(results);
  expect(resumed.userTextsSinceReply).toEqual([followUp]);
  expect(model.requests('compaction')).toHaveLength(2);
  expect(model.requests('main')).toHaveLength(51);
});
