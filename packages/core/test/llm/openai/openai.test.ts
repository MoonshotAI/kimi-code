import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';

import {
  aimockEndpoint,
  doneOutcome,
  openAIChunk,
  rawMockResponse,
  runDecodeFixtures,
  runEncodeFixtures,
  runGenerate,
  runTransportFixtures,
  testModule,
  useAimockServer,
} from '../harness';
import { openAIDecodeFixtures } from './fixtures/decode';
import { openAIEncodeFixtures } from './fixtures/encode';
import { openAITransportFixtures } from './fixtures/transport';

describe('OpenAI encode fixtures', () => {
  runEncodeFixtures(openAIProtocol, openAIEncodeFixtures, (request) => acceptanceProblems('openai', request.params));
});

describe('OpenAI decode fixtures', () => {
  runDecodeFixtures(openAIProtocol, openAIDecodeFixtures);
});

describe('OpenAI transport fixtures', () => {
  runTransportFixtures(openAIProtocol, openAITransportFixtures, 'openai-chat');
});

describe('OpenAI usage without prompt tokens', () => {
  const server = useAimockServer();

  it('estimates the prompt when the provider only reports cached and completion tokens', async () => {
    server().llm.on({ predicate: () => true }, rawMockResponse('openai-chat', {
      sse: {
        done: true,
        events: [openAIChunk({ role: 'assistant', content: 'Hi' }, {
          finishReason: 'stop',
          usage: { completion_tokens: 10, prompt_tokens_details: { cached_tokens: 5 } },
        })],
      },
    }));

    const { outcome } = await runGenerate(openAIProtocol, {
      module: testModule(),
      endpoint: aimockEndpoint(server().url, '/v1'),
    });

    expect(doneOutcome(outcome).usage).toMatchObject({ source: 'partial', output: 10, inputCacheRead: 5 });
  });
});
