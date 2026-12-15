import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe } from 'vitest';

import {
  kimiAnthropicProtocol,
  kimiOpenAIProtocol,
  kimiResponsesProtocol,
} from '#/llm/builtin/provider/kimi/protocol';

import {
  runDecodeFixtures,
  runEncodeFixtures,
  runTransportFixtures,
} from '../harness';
import { kimiOpenAIDecodeFixtures } from './fixtures/decode';
import {
  kimiAnthropicEncodeFixtures,
  kimiOpenAIEncodeFixtures,
  kimiResponsesEncodeFixtures,
} from './fixtures/encode';
import {
  kimiAnthropicTransportFixtures,
  kimiOpenAITransportFixtures,
  kimiResponsesTransportFixtures,
} from './fixtures/transport';

describe('Kimi OpenAI fixtures', () => {
  runEncodeFixtures(kimiOpenAIProtocol, kimiOpenAIEncodeFixtures, (request) => acceptanceProblems('openai', request.params, { dialect: 'kimi' }));
  runDecodeFixtures(kimiOpenAIProtocol, kimiOpenAIDecodeFixtures);
  runTransportFixtures(kimiOpenAIProtocol, kimiOpenAITransportFixtures, 'openai-chat');
});

describe('Kimi Responses fixtures', () => {
  runEncodeFixtures(kimiResponsesProtocol, kimiResponsesEncodeFixtures, (request) => acceptanceProblems('openai-responses', request.params));
  runTransportFixtures(kimiResponsesProtocol, kimiResponsesTransportFixtures, 'openai-responses');
});

describe('Kimi Anthropic fixtures', () => {
  runEncodeFixtures(kimiAnthropicProtocol, kimiAnthropicEncodeFixtures, (request) => acceptanceProblems('anthropic', request.params));
  runTransportFixtures(kimiAnthropicProtocol, kimiAnthropicTransportFixtures, 'anthropic');
});
