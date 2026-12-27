import { httpError, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

test.for([
  ['tokens', 'Invalid request: Your request exceeded model token limit: 262144 (requested: 270312)'],
  ['bytes', 'total message size 2186041 exceeds limit 2097152'],
])('shortens the conversation and answers when Kimi refuses it for its size in %s', async ([, message], { agent, model }) => {
  agent.configure({
    provider: { type: 'kimi', baseUrl: 'https://provider.example.test/v1', apiKey: 'test-key', model: 'k3.1-pro' },
    modelCapabilities: { image_in: false, video_in: false, audio_in: false, thinking: false, tool_use: true, maxContextSize: 1_048_576 },
  });
  await agent.restorePersisted();
  const ask = async (text: string) => {
    const ended = agent.untilTurnEnd();
    await agent.rpc.prompt({ input: [{ type: 'text', text }] });
    return ended;
  };

  model.lane('compaction').script(say('The harbour visit is planned for Friday.'));
  model.script(say('Friday suits the harbour visit.'), httpError(400, { type: 'invalid_request_error', message }), say('Pack a raincoat.'));
  await ask('Which day suits the harbour visit?');

  expect(await ask('What should I pack?')).toContainEqual(
    expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
  );
  expect(model.requests().map(({ lane }) => lane)).toEqual(['main', 'main', 'compaction', 'main']);
  expect(model.requests('main').at(-1)?.texts('user').join('\n')).toContain('The harbour visit is planned for Friday.');
});
