import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe } from 'vitest';

import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';

import {
  runDecodeFixtures,
  runEncodeFixtures,
  runTransportFixtures,
} from '../harness';
import { googleGenAIDecodeFixtures } from './fixtures/decode';
import { googleGenAIEncodeFixtures } from './fixtures/encode';
import { googleGenAITransportFixtures } from './fixtures/transport';

describe('Google GenAI encode fixtures', () => {
  runEncodeFixtures(googleGenAIProtocol, googleGenAIEncodeFixtures, (request) => acceptanceProblems('google', {
    contents: request.params.contents,
    tools: request.params.config?.tools,
    systemInstruction: request.params.config?.systemInstruction,
  }));
});

describe('Google GenAI decode fixtures', () => {
  runDecodeFixtures(googleGenAIProtocol, googleGenAIDecodeFixtures);
});

describe('Google GenAI transport fixtures', () => {
  runTransportFixtures(googleGenAIProtocol, googleGenAITransportFixtures, 'gemini');
});
