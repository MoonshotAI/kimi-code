import { expect, it } from 'vitest';

import { ScopedAppendLogStore } from '../../packages/agent-core-v2/test/session/scopedAppendLogStore';
import { createFakeModel, say } from '../../packages/testkit/src/model';

it('restores only the journal of the requested agent and key after another agent rewrites its own journal', async () => {
  const store = new ScopedAppendLogStore();
  const binding = (agentId: string) => ({ type: 'environment.set_binding', agentId, environmentId: 'local' });
  store.append('main', 'wire', binding('main'));
  store.append('child', 'wire', binding('child'));
  store.append('child', 'other', binding('other'));
  const read = async (agent: string, key: string) => {
    const records = [];
    for await (const record of store.read(agent, key)) records.push(record);
    return records;
  };
  expect(await read('child', 'wire')).toEqual([binding('child')]);
  expect(await read('unrelated', 'wire')).toEqual([]);
  await store.rewrite('child', 'wire', []);
  expect(await read('child', 'wire')).toEqual([]);
  expect(await read('main', 'wire')).toEqual([binding('main')]);
  expect(await read('child', 'other')).toEqual([binding('other')]);
});

it('verifies one real request but detects a second request for the same scripted reply', async () => {
  const model = createFakeModel();
  const ask = () => model.fetch('https://testkit.invalid/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'probe',
      messages: [{ role: 'user', content: 'Check once.' }],
      tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }],
    }),
  });
  try {
    model.script(say('Checked.'));
    expect(await (await ask()).text()).toContain('Checked.');
    model.verify();
    const extra = await ask();
    expect(extra.status).toBe(400);
    expect(() => model.verify()).toThrow(/request #1 on lane "main" had no scripted step/);
  } finally {
    await model.close();
  }
});
