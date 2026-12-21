import { agent as delegate, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IConfigService } from '#/app/config/config';
import type { ModelRecord } from '#/features/providerCatalog/catalog/model/model';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { AGENT_WIRE_RECORD_KEY } from '#/wire/record';
import { MOCK_PROVIDER, permissionModeServices, testkitAgentFixtures, type TestkitAgentFixtures } from './index';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

test('resumes a child with its own history and original model after the default changes', async ({ agent, model }) => {
  const parent = 'Review the changes in this branch';
  const question = 'Which checks failed?';
  const answer = 'The formatter failed.';
  const followUp = 'Run that check again';
  model.script(delegate({ description: 'Inspect checks', prompt: question }), say('Review complete.'));
  model.lane('subagent').script(say(answer));
  await agent.rpc.prompt({ input: [{ type: 'text', text: parent }] });
  await agent.untilTurnEnd();

  const { agents } = await agent.get(ISessionMetadata).read();
  const children = Object.keys(agents ?? {}).filter((id) => id !== 'main');
  expect(children).toHaveLength(1);
  const first = model.requests('subagent')[0]!;
  expect(first.texts('user').join('\n')).toContain(question);
  expect(first.texts('user').join('\n')).not.toContain(parent);
  expect(first.view.model).toBe(MOCK_PROVIDER.model);

  const main = await agent.persistedWireRecords();
  const prompts = main.filter((record) => record.type === 'turn.prompt');
  expect(prompts).toHaveLength(1);
  expect(JSON.stringify(prompts[0])).toContain(parent);

  const config = agent.get(IConfigService);
  await config.replace('models', {
    ...config.get<Readonly<Record<string, ModelRecord>>>('models'),
    helper: { provider: 'test-provider', model: 'other-model', maxContextSize: 262_144, capabilities: ['tool_use'] },
  });
  await config.replace('secondaryModel', { defaultModel: 'helper', models: { helper: 'new default' } });

  const resumed = await agent.resumeFromWire();
  try {
    model.script(delegate({ description: 'Rerun check', prompt: followUp, resume: children[0]! }), say('Done.'));
    model.lane('subagent').script(say('The formatter passed.'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Follow up on the review' }] });
    await resumed.untilTurnEnd();

    const requests = model.requests('subagent');
    expect(requests, model.requests('main').at(-1)?.texts('tool').join('\n')).toHaveLength(2);
    const next = requests[1]!;
    expect(next.view.model).toBe(first.view.model);
    expect(next.texts('user').join('\n')).toContain(question);
    expect(next.texts('assistant')).toContain(answer);
    expect(next.userTextsSinceReply.join('\n')).toContain(followUp);
    expect(next.texts('user').join('\n')).not.toContain(parent);
    const childCache = model.promptCache().filter((entry) => entry.role === 'subagent');
    expect(childCache).toHaveLength(2);
    expect(childCache[1]?.baseline).toBe(first.index);
    expect(childCache[1]?.break).toBeUndefined();
    expect(next.view.messages.slice(0, first.view.messages.length)).toEqual(first.view.messages);

    model.script(delegate({ description: 'Start a new check', prompt: 'Check the docs' }), say('Finished.'));
    model.lane('subagent').script(say('Docs are current.'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Ask another reviewer about the docs' }] });
    await resumed.untilTurnEnd();
    expect(model.requests('subagent').map((request) => request.view.model)).toEqual([
      MOCK_PROVIDER.model, MOCK_PROVIDER.model, 'other-model',
    ]);
  } finally {
    await resumed.dispose();
  }
});

test('takes independent snapshots of sibling logs on each resume', async ({ agent }) => {
  const scope = agent.get(ISessionContext);
  const a = scope.scope('agents/reviewer');
  const b = scope.scope('agents/writer');
  const key = AGENT_WIRE_RECORD_KEY;
  const source = agent.get(IAppendLogStore);
  const read = async (store: IAppendLogStore, path: string) => {
    const records = [];
    for await (const record of store.read(path, key)) records.push(record);
    return records;
  };
  await source.rewrite(a, key, [{ text: 'review' }]);
  await source.rewrite(b, key, [{ text: 'write' }]);

  const first = await agent.resumeFromWire();
  try {
    const copy = first.get(IAppendLogStore);
    await source.rewrite(a, key, [{ text: 'later review' }]);
    expect(await read(copy, a)).toEqual([{ text: 'review' }]);
    expect(await read(copy, b)).toEqual([{ text: 'write' }]);
    await copy.rewrite(b, key, [{ text: 'revised draft' }]);
    expect(await read(source, b)).toEqual([{ text: 'write' }]);

    const second = await first.resumeFromWire();
    try {
      const replay = second.get(IAppendLogStore);
      expect(await read(replay, a)).toEqual([{ text: 'review' }]);
      expect(await read(replay, b)).toEqual([{ text: 'revised draft' }]);
    } finally {
      await second.dispose();
    }
  } finally {
    await first.dispose();
  }
});
