import { acceptanceProblems } from '@moonshot-ai/testkit/model';
import { describe, expect, it } from 'vitest';

import { openAIResponsesProtocol } from '#/llm/builtin/protocol/openai-responses/index';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { kimiOpenAIProtocol } from '#/llm/builtin/provider/kimi/protocol';
import {
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
  type AssistantMessage,
  type StreamedMessagePart,
} from '#/llm/message';

import {
  accumulatedMessage,
  aimockEndpoint,
  doneOutcome,
  openAIChunk,
  rawMockResponse,
  runDecodeFixtures,
  runEncodeFixtures,
  runGenerate,
  runTransportFixtures,
  TEST_MODEL,
  testModule,
  useAimockServer,
} from '../harness';
import { openAIDecodeFixtures } from './fixtures/decode';
import { openAIEncodeFixtures } from './fixtures/encode';
import { openAITransportFixtures } from './fixtures/transport';

function asRecords(value: unknown): Record<string, unknown>[] {
  return value as Record<string, unknown>[];
}

function decodeResponsesToAssistant(chunks: Iterable<Record<string, unknown>>): AssistantMessage {
  const parts: StreamedMessagePart[] = [];
  const decoder = openAIResponsesProtocol.decoder(testModule(), {
    onDelta: (part) => parts.push(part),
    onFinish: () => {},
    onMessageId: () => {},
    onUsage: () => {},
    onError: (error) => {
      throw new Error(error.message);
    },
    onToolCallEnd: () => {},
  });
  for (const chunk of chunks) decoder.push(chunk);
  decoder.end();
  return accumulatedMessage(parts);
}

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

describe('OpenAI Chat Completions foreign reasoning key normalization', () => {
  it('routes OpenAI Responses reasoning_text to reasoning_content on openAIProtocol and kimiOpenAIProtocol with tool calls', () => {
    const messages = [
      createUserMessage('Weather for Paris?'),
      createAssistantMessage(
        [{ type: 'think', think: 'internal plan from responses', reasoningKey: 'reasoning_text' }],
        [{ type: 'function', id: 'call_1', name: 'Forecast', arguments: '{"city":"Paris"}' }],
      ),
      createToolMessage('call_1', 'sunny'),
    ];

    for (const options of [undefined, { reasoningKey: 'reasoning_content' }] as const) {
      const openAIRequest = openAIProtocol.encode(testModule({
        model: { ...TEST_MODEL, thinking: { effort: 'high', keep: 'all' } },
        messages,
        options,
      }));
      expect(acceptanceProblems('openai', openAIRequest.params)).toEqual([]);
      const openAIAssistant = asRecords(openAIRequest.params.messages)[1]!;
      expect(openAIAssistant['reasoning_content']).toBe('internal plan from responses');
      expect(Object.hasOwn(openAIAssistant, 'reasoning_text')).toBe(false);

      for (const thinking of [{ effort: 'high', keep: 'all' }, { effort: 'off' }] as const) {
        const kimiRequest = kimiOpenAIProtocol.encode(testModule({
          model: {
            ...TEST_MODEL,
            spec: { ...TEST_MODEL.spec, provider: 'kimi', name: 'kimi-k2-thinking' },
            thinking,
          },
          messages,
          options,
        }));
        expect(acceptanceProblems('openai', kimiRequest.params, { dialect: 'kimi' })).toEqual([]);
        const kimiAssistant = asRecords(kimiRequest.params.messages)[1]!;
        expect(kimiAssistant['reasoning_content']).toBe('internal plan from responses');
        expect(Object.hasOwn(kimiAssistant, 'reasoning_text')).toBe(false);
      }
    }
  });

  it('normalizes streaming and non-streaming OpenAI Responses plaintext reasoning with encrypted trailing parts', () => {
    const reasoningItem = {
      type: 'reasoning',
      id: 'rs_1',
      summary: [],
      content: [{ type: 'reasoning_text', text: 'step 1' }],
      encrypted_content: 'enc_1',
    };
    const trailingEncryptedItem = {
      type: 'reasoning',
      id: 'rs_2',
      summary: [],
      content: [{ type: 'reasoning_text', text: '' }],
      encrypted_content: 'enc_2',
    };
    const callItem = {
      type: 'function_call',
      id: 'fc_1',
      call_id: 'call_1',
      name: 'Forecast',
      arguments: '{"city":"Paris"}',
      status: 'completed',
    };
    const response = {
      id: 'resp_1',
      status: 'completed',
      output: [reasoningItem, trailingEncryptedItem, callItem],
      usage: { input_tokens: 10, output_tokens: 4 },
    };
    const streamedChunks: Record<string, unknown>[] = [
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'reasoning', id: 'rs_1', summary: [], content: [] },
      },
      {
        type: 'response.content_part.added',
        output_index: 0,
        item_id: 'rs_1',
        content_index: 0,
        part: { type: 'reasoning_text', text: '' },
      },
      {
        type: 'response.reasoning_text.delta',
        output_index: 0,
        item_id: 'rs_1',
        content_index: 0,
        delta: 'step ',
      },
      {
        type: 'response.reasoning_text.delta',
        output_index: 0,
        item_id: 'rs_1',
        content_index: 0,
        delta: '1',
      },
      { type: 'response.output_item.done', output_index: 0, item: reasoningItem },
      { type: 'response.output_item.done', output_index: 1, item: trailingEncryptedItem },
      {
        type: 'response.output_item.added',
        output_index: 2,
        item: { ...callItem, arguments: '', status: 'in_progress' },
      },
      {
        type: 'response.function_call_arguments.delta',
        output_index: 2,
        item_id: 'fc_1',
        delta: callItem.arguments,
      },
      { type: 'response.output_item.done', output_index: 2, item: callItem },
      { type: 'response.completed', response },
    ];

    const decodedModes = [
      decodeResponsesToAssistant(streamedChunks),
      decodeResponsesToAssistant(openAIResponsesProtocol.replay(response)),
    ];

    for (const settled of decodedModes) {
      expect(settled.content).toEqual([
        { type: 'think', think: 'step 1', encrypted: 'enc_1', reasoningKey: 'reasoning_text' },
        { type: 'think', think: '', encrypted: 'enc_2', reasoningKey: 'reasoning_text' },
      ]);
      const history = [
        createUserMessage('Weather for Paris?'),
        settled,
        createToolMessage('call_1', 'sunny'),
      ];

      const openAIRequest = openAIProtocol.encode(testModule({ messages: history }));
      expect(acceptanceProblems('openai', openAIRequest.params)).toEqual([]);
      const openAIAssistant = asRecords(openAIRequest.params.messages)[1]!;
      expect(openAIAssistant['reasoning_content']).toBe('step 1');
      expect(Object.hasOwn(openAIAssistant, 'reasoning_text')).toBe(false);

      const kimiRequest = kimiOpenAIProtocol.encode(testModule({
        model: {
          ...TEST_MODEL,
          spec: { ...TEST_MODEL.spec, provider: 'kimi', name: 'kimi-k2-thinking' },
          thinking: { effort: 'high', keep: 'all' },
        },
        messages: history,
        options: { reasoningKey: 'reasoning_content' },
      }));
      expect(acceptanceProblems('openai', kimiRequest.params, { dialect: 'kimi' })).toEqual([]);
      const kimiAssistant = asRecords(kimiRequest.params.messages)[1]!;
      expect(kimiAssistant['reasoning_content']).toBe('step 1');
      expect(Object.hasOwn(kimiAssistant, 'reasoning_text')).toBe(false);
    }

    const emptyEncryptedOnly = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('hi'),
        createAssistantMessage(
          [{ type: 'think', think: '', encrypted: 'enc_only', reasoningKey: 'reasoning_text' }],
          [{ type: 'function', id: 'call_2', name: 'Forecast', arguments: '{}' }],
        ),
        createToolMessage('call_2', 'ok'),
      ],
    }));
    const emptyAssistant = asRecords(emptyEncryptedOnly.params.messages)[1]!;
    expect(emptyAssistant['reasoning_content']).toBe('');
    expect(Object.hasOwn(emptyAssistant, 'reasoning_text')).toBe(false);
  });

  it('routes foreign reasoningKey to custom options.reasoningKey or detectedReasoningKey while preserving known Chat Completions keys', () => {
    const messages = [
      createUserMessage('hi'),
      createAssistantMessage([
        { type: 'think', think: 'from responses', reasoningKey: 'reasoning_text' },
        { type: 'text', text: 'Answer' },
      ]),
    ];

    for (const key of ['reasoning', 'custom_reasoning'] as const) {
      const request = openAIProtocol.encode(testModule({
        messages,
        options: { reasoningKey: key },
      }));
      const assistant = asRecords(request.params.messages)[1]!;
      expect(assistant[key]).toBe('from responses');
      expect(Object.hasOwn(assistant, 'reasoning_text')).toBe(false);
      expect(Object.hasOwn(assistant, 'reasoning_content')).toBe(false);
    }

    for (const detectedReasoningKey of ['reasoning', () => 'reasoning'] as const) {
      const detectedRequest = openAIProtocol.encode(testModule({
        messages,
        options: { detectedReasoningKey },
      }));
      const detectedAssistant = asRecords(detectedRequest.params.messages)[1]!;
      expect(detectedAssistant['reasoning']).toBe('from responses');
      expect(Object.hasOwn(detectedAssistant, 'reasoning_text')).toBe(false);
      expect(Object.hasOwn(detectedAssistant, 'reasoning_content')).toBe(false);
    }

    const customMerged = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('hi'),
        createAssistantMessage([
          { type: 'think', think: 'A', reasoningKey: 'custom_reasoning' },
          { type: 'think', think: 'B', reasoningKey: 'reasoning_text' },
          { type: 'think', think: 'C' },
        ]),
      ],
      options: { reasoningKey: 'custom_reasoning' },
    }));
    const customAssistant = asRecords(customMerged.params.messages)[1]!;
    expect(customAssistant['custom_reasoning']).toBe('ABC');
    expect(Object.hasOwn(customAssistant, 'reasoning_text')).toBe(false);
    expect(Object.hasOwn(customAssistant, 'reasoning_content')).toBe(false);

    const knownWithCustomTarget = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('hi'),
        createAssistantMessage([
          { type: 'think', think: 'from chat', reasoningKey: 'reasoning_content' },
          { type: 'think', think: 'from responses', reasoningKey: 'reasoning_text' },
        ]),
      ],
      options: { reasoningKey: 'custom_reasoning' },
    }));
    const mixedCustomAssistant = asRecords(knownWithCustomTarget.params.messages)[1]!;
    expect(mixedCustomAssistant['reasoning_content']).toBe('from chat');
    expect(mixedCustomAssistant['custom_reasoning']).toBe('from responses');
    expect(Object.hasOwn(mixedCustomAssistant, 'reasoning_text')).toBe(false);
  });

  it('routes unindexed reasoning_details think parts to the target reasoning key without emitting string reasoning_details', () => {
    const messages = [
      createUserMessage('hi'),
      createAssistantMessage([
        { type: 'think', think: 'unindexed detail', reasoningKey: 'reasoning_details' },
        { type: 'text', text: 'Answer' },
      ]),
    ];

    const defaultRequest = openAIProtocol.encode(testModule({ messages }));
    expect(acceptanceProblems('openai', defaultRequest.params)).toEqual([]);
    const defaultAssistant = asRecords(defaultRequest.params.messages)[1]!;
    expect(defaultAssistant['reasoning_content']).toBe('unindexed detail');
    expect(Object.hasOwn(defaultAssistant, 'reasoning_details')).toBe(false);

    const configuredRequest = openAIProtocol.encode(testModule({
      messages,
      options: { reasoningKey: 'reasoning' },
    }));
    expect(acceptanceProblems('openai', configuredRequest.params)).toEqual([]);
    const configuredAssistant = asRecords(configuredRequest.params.messages)[1]!;
    expect(configuredAssistant['reasoning']).toBe('unindexed detail');
    expect(Object.hasOwn(configuredAssistant, 'reasoning_details')).toBe(false);
    expect(Object.hasOwn(configuredAssistant, 'reasoning_content')).toBe(false);
  });

  it('merges mixed reasoning_text, unstamped, known, and hidden think parts in order without leaking reasoning_text', () => {
    const mergedDefault = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('hi'),
        createAssistantMessage([
          { type: 'think', think: 'first ', reasoningKey: 'reasoning_text' },
          { type: 'think', think: 'second ' },
          { type: 'think', think: 'third', reasoningKey: 'reasoning_content' },
          { type: 'think', think: 'secret', hidden: true, reasoningKey: 'reasoning_text' },
          { type: 'text', text: 'Done' },
        ]),
      ],
    }));
    const mergedAssistant = asRecords(mergedDefault.params.messages)[1]!;
    expect(mergedAssistant['reasoning_content']).toBe('first second third');
    expect(Object.hasOwn(mergedAssistant, 'reasoning_text')).toBe(false);

    const hiddenOnly = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('hi'),
        createAssistantMessage([
          { type: 'think', think: 'secret', hidden: true, reasoningKey: 'reasoning_text' },
          { type: 'text', text: 'Done' },
        ]),
      ],
    }));
    const hiddenAssistant = asRecords(hiddenOnly.params.messages)[1]!;
    expect(hiddenAssistant['reasoning_content']).toBe('');
    expect(Object.hasOwn(hiddenAssistant, 'reasoning_text')).toBe(false);

    const mixedWithOverride = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('hi'),
        createAssistantMessage([
          { type: 'think', think: 'A', reasoningKey: 'reasoning_content' },
          { type: 'think', think: 'B', reasoningKey: 'reasoning_text' },
          { type: 'think', think: 'C' },
        ]),
      ],
      options: { reasoningKey: 'reasoning' },
    }));
    const overrideAssistant = asRecords(mixedWithOverride.params.messages)[1]!;
    expect(overrideAssistant['reasoning_content']).toBe('A');
    expect(overrideAssistant['reasoning']).toBe('BC');
    expect(Object.hasOwn(overrideAssistant, 'reasoning_text')).toBe(false);

    const inferredFromHistory = openAIProtocol.encode(testModule({
      messages: [
        createUserMessage('turn 1'),
        createAssistantMessage([
          { type: 'think', think: 'T1', reasoningKey: 'reasoning' },
          { type: 'text', text: 'R1' },
        ]),
        createUserMessage('turn 2'),
        createAssistantMessage([
          { type: 'think', think: 'T2', reasoningKey: 'reasoning_text' },
          { type: 'text', text: 'R2' },
        ]),
      ],
    }));
    const inferredMessages = asRecords(inferredFromHistory.params.messages);
    expect(inferredMessages[1]!['reasoning']).toBe('T1');
    expect(inferredMessages[3]!['reasoning']).toBe('T2');
    expect(Object.hasOwn(inferredMessages[3]!, 'reasoning_text')).toBe(false);
    expect(Object.hasOwn(inferredMessages[3]!, 'reasoning_content')).toBe(false);
  });
});
