import { agent as subagent, rawResponse, say, type RawResponseOptions } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { LOOP_CONTROL_SECTION } from '#/agent/loop/configSection';
import { IConfigService } from '#/app/config/config';

import { MOCK_PROVIDER, testkitAgentFixtures, type TestAgentContext, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

const GATEWAY_PAGE: RawResponseOptions = {
  status: 502,
  headers: { 'content-type': 'text/html' },
  chunks: [
    '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n',
    '<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n',
  ],
};

async function ask(agent: TestAgentContext): Promise<readonly unknown[]> {
  await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 1 });
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
  return agent.untilTurnEnd();
}

function failedTurn(message: string, statusCode: number): unknown {
  const error = expect.objectContaining({ message, details: expect.objectContaining({ statusCode }) });
  return expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'failed', error }) });
}

test.for([
  { type: 'kimi', baseUrl: 'https://api.example.test/v1' },
  { type: 'openai', baseUrl: 'https://api.example.test/v1' },
  { type: 'openai_responses', baseUrl: 'https://api.example.test/v1' },
  { type: 'anthropic', baseUrl: 'https://api.example.test' },
  { type: 'google-genai', baseUrl: 'https://api.example.test' },
] as const)('a $type request answered by a gateway HTML page fails with the page title', async (provider, { agent, model }) => {
  agent.configure({ provider: { ...MOCK_PROVIDER, ...provider } });
  model.script(rawResponse(GATEWAY_PAGE));

  expect(await ask(agent)).toContainEqual(failedTurn('502 Bad Gateway', 502));
});

test.for([
  { body: 'an HTML page without a title', status: 502, type: 'text/html', text: '<html>bad gateway</html>', message: 'HTTP 502 Bad Gateway' },
  { body: 'JSON without a message', status: 404, type: 'application/json', text: '{"detail":"Not Found"}', message: 'HTTP 404 Not Found' },
])('a request answered by $body fails with the HTTP status', async ({ status, type, text, message }, { agent, model }) => {
  model.script(rawResponse({ status, headers: { 'content-type': type }, chunks: [text] }));

  expect(await ask(agent)).toContainEqual(failedTurn(message, status));
});

test('a subagent answered by a gateway HTML page tells the parent model why it failed', async ({ agent, model }) => {
  model.script(subagent({ description: 'Review files', prompt: 'Review a.ts.' }), say('Reported.'));
  model.lane('subagent').script(rawResponse(GATEWAY_PAGE));

  await ask(agent);

  expect(model.requests('main').at(-1)!.texts('tool').at(-1)).toContain('Reason: 502 Bad Gateway\n');
});
