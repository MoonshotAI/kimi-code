import { describe, expect, it, vi } from 'vitest';

import { anthropicProtocol } from '#/llm/builtin/protocol/anthropic/index';
import { googleGenAIProtocol } from '#/llm/builtin/protocol/google-genai/index';
import { openAIResponsesProtocol } from '#/llm/builtin/protocol/openai-responses/index';
import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import { kimiOpenAIProtocol } from '#/llm/builtin/provider/kimi/protocol';
import {
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
  type Message,
} from '#/llm/message';
import { ThinkingConfigError } from '#/llm/protocol/errors';
import type { Protocol } from '#/llm/protocol/protocol';
import {
  defaultThinkingEffortForModel,
  modelSupportsThinking,
  resolveThinkingEffortForModel,
  resolveThinkingKeep,
} from '#/llm/thinking';
import type { LlmRequestModel, LlmRequestProfile, ModelThinkingMetadata } from '#/llm/request';

import { asyncChunks, runGenerate, TEST_MODEL, testModule } from './harness';

function record(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function records(value: unknown): Record<string, unknown>[] {
  return value as Record<string, unknown>[];
}

function toolHistory(): readonly Message[] {
  return [
    createUserMessage('hi'),
    createAssistantMessage([], [
      { type: 'function', id: 'call_1', name: 'snap', arguments: '{}' },
    ]),
    createToolMessage('call_1', [
      { type: 'text', text: 'shot taken' },
      { type: 'image_url', imageUrl: { url: 'https://example.test/shot.png' } },
    ]),
  ];
}

function modelWith<TOptions = never>(profile: {
  readonly model?: LlmRequestModel;
  readonly profile?: LlmRequestProfile;
  readonly messages?: readonly Message[];
  readonly options?: TOptions;
} = {}) {
  return testModule<TOptions>({
    model: profile.model ?? TEST_MODEL,
    profile: profile.profile,
    messages: profile.messages ?? [createUserMessage('hi')],
    options: profile.options,
  });
}

describe('response format and tool result conversion', () => {
  it('maps json_object and json_schema to response_format', () => {
    const jsonObject = openAIProtocol.encode(modelWith({
      model: { ...TEST_MODEL, responseFormat: { type: 'json_object' } },
    }));
    expect(record(jsonObject.params)['response_format']).toEqual({ type: 'json_object' });

    const jsonSchema = {
      name: 'answer',
      schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
      strict: true,
      description: 'structured answer',
    };
    const schemaRequest = openAIProtocol.encode(modelWith({
      model: { ...TEST_MODEL, responseFormat: { type: 'json_schema', jsonSchema } },
    }));
    expect(record(schemaRequest.params)['response_format']).toEqual({
      type: 'json_schema',
      json_schema: jsonSchema,
    });
  });

  it('forces tool results to plain text when set to extract_text', () => {
    const request = openAIProtocol.encode(modelWith({
      messages: toolHistory(),
      options: { toolMessageConversion: 'extract_text' },
    }));
    const messages = records(record(request.params)['messages']);
    expect(messages.find((message) => message['role'] === 'tool')?.['content']).toBe(
      'shot taken\n(image omitted: tool result converted to plain text)',
    );
    expect(messages.filter((message) => message['role'] === 'user')).toHaveLength(1);
    expect(JSON.stringify(messages)).not.toContain('image_url');
  });

  it('applies request-level extract_text on the openai path', () => {
    const request = openAIProtocol.encode(modelWith({
      messages: toolHistory(),
      options: { toolMessageConversion: 'extract_text' },
    }));
    const tool = records(record(request.params)['messages']).find((message) => message['role'] === 'tool');
    expect(tool?.['content']).toBe('shot taken\n(image omitted: tool result converted to plain text)');
  });

  it('applies request-level keep_parts on the openai path', () => {
    const request = openAIProtocol.encode(modelWith({
      messages: toolHistory(),
      options: { toolMessageConversion: 'keep_parts' },
    }));
    const tool = records(record(request.params)['messages']).find((message) => message['role'] === 'tool');
    expect(tool?.['content']).toEqual([
      { type: 'text', text: 'shot taken' },
      { type: 'image_url', image_url: { url: 'https://example.test/shot.png' } },
    ]);
  });

  it('lets the request config override the kimi keep_parts default', () => {
    const keeping = kimiOpenAIProtocol.encode(modelWith({ messages: toolHistory() }));
    const keptTool = records(record(keeping.params)['messages']).find((message) => message['role'] === 'tool');
    expect(keptTool?.['content']).toEqual([
      { type: 'text', text: 'shot taken' },
      { type: 'image_url', image_url: { url: 'https://example.test/shot.png' } },
    ]);

    const extracting = kimiOpenAIProtocol.encode(modelWith({
      messages: toolHistory(),
      options: { toolMessageConversion: 'extract_text' },
    }));
    const extractedTool = records(record(extracting.params)['messages']).find((message) => message['role'] === 'tool');
    expect(extractedTool?.['content']).toBe('shot taken\n(image omitted: tool result converted to plain text)');
  });

  it('applies request-level extract_text on the responses path', () => {
    const request = openAIResponsesProtocol.encode(modelWith({
      messages: toolHistory(),
      options: { toolMessageConversion: 'extract_text' },
    }));
    const input = records(record(request.params)['input']);
    expect(input.find((item) => item['type'] === 'function_call_output')?.['output']).toBe(
      'shot taken\n(image omitted: tool result converted to plain text)',
    );
    expect(JSON.stringify(input)).not.toContain('input_image');
  });

  it('nests inline tool result media in functionResponse for uppercase Gemini 3 model names', () => {
    const request = googleGenAIProtocol.encode(modelWith({
      model: { ...TEST_MODEL, spec: { ...TEST_MODEL.spec, name: 'Gemini-3-pro-preview' } },
      messages: [
        createAssistantMessage([], [
          { type: 'function', id: 'call_1', name: 'snap', arguments: '{}' },
        ]),
        createToolMessage('call_1', [
          { type: 'text', text: 'shot taken' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
        ]),
      ],
    }));
    const contents = records(record(request.params)['contents']);
    expect(contents.at(-1)).toEqual({
      role: 'user',
      parts: [
        {
          functionResponse: {
            id: undefined,
            name: 'snap',
            response: { output: 'shot taken' },
            parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }],
          },
        },
      ],
    });
  });
});

describe('non-streaming protocol replay', () => {
  it('issues non-streaming requests with isomorphic event sequence', async () => {
    const cases: { readonly protocol: Protocol<never>; readonly response: unknown; readonly model: string }[] = [
      {
        protocol: openAIProtocol,
        model: 'gpt-4o',
        response: {
          id: 'chatcmpl-1',
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Bash', arguments: '{}' } }],
            },
            finish_reason: 'tool_calls',
          }],
          usage: { prompt_tokens: 3, completion_tokens: 1 },
        },
      },
      {
        protocol: openAIResponsesProtocol,
        model: 'gpt-5-codex',
        response: {
          id: 'resp_1',
          status: 'completed',
          output: [{
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'hi' }],
          }],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
      },
      {
        protocol: anthropicProtocol,
        model: 'claude-sonnet-4-20250514',
        response: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'text', text: 'hi' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 2 },
        },
      },
      {
        protocol: googleGenAIProtocol,
        model: 'gemini-2.5-flash',
        response: {
          candidates: [{ content: { role: 'model', parts: [{ text: 'hi' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
        },
      },
    ];

    for (const { protocol, response, model } of cases) {
      const calls: string[] = [];
      const patched: Protocol<never> = {
        ...protocol,
        send: async () => {
          calls.push('send');
          return { body: response, headers: { 'x-request-id': 'req-1' } };
        },
        sendStream: async () => {
          calls.push('sendStream');
          return { body: asyncChunks(protocol.replay(response)), headers: { 'x-request-id': 'req-1' } };
        },
      };
      const modelConfig = { ...TEST_MODEL, spec: { ...TEST_MODEL.spec, name: model } };
      const profile = {
        tools: [{
          name: 'Bash',
          description: 'Run a command',
          parameters: { type: 'object', properties: {} },
        }],
      };
      const nonStream = await runGenerate(patched, {
        module: testModule({ model: modelConfig, profile }),
        stream: false,
      });
      const streamed = await runGenerate(patched, {
        module: testModule({ model: modelConfig, profile }),
        stream: true,
      });
      const semantic = (events: typeof nonStream.events) => events
        .filter((event) => event.type.startsWith('llm.delta.') || event.type === 'llm.ended')
        .map((event) => {
          if (event.type === 'llm.delta.timing') {
            return {
              ...event,
              firstTokenLatencyMs: undefined,
              streamDurationMs: undefined,
              requestBuildMs: undefined,
              serverFirstTokenMs: undefined,
              serverDecodeMs: undefined,
              clientConsumeMs: undefined,
              clientBlockedMs: undefined,
            };
          }
          return event.type === 'llm.ended'
            ? { ...event, outcome: { ...event.outcome, timing: undefined } }
            : event;
        });

      expect(calls).toEqual(['send', 'sendStream']);
      expect(nonStream.outcome.type).toBe('done');
      expect(semantic(nonStream.events)).toEqual(semantic(streamed.events));
      expect(semantic(nonStream.events).map((event) => event.type)).toContain('llm.delta.part');
      expect(semantic(nonStream.events).map((event) => event.type)).toContain('llm.delta.finish');
      expect(semantic(nonStream.events).at(-1)?.type).toBe('llm.ended');
    }
  });
});

describe('thinking request configuration', () => {
  it('encodes thinking configs and resolves thinking defaults and keep', () => {
    const declared = {
      ...TEST_MODEL.spec,
      capability: { thinking: true },
      thinking: { supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
    };
    const withoutDefault = {
      ...declared,
      thinking: { supportEfforts: ['low', 'medium', 'high'] },
    };
    expect(modelSupportsThinking(declared)).toBe(true);
    expect(modelSupportsThinking(TEST_MODEL.spec)).toBe(true);
    expect(modelSupportsThinking({ ...TEST_MODEL.spec, capability: { thinking: false }, thinking: undefined })).toBe(false);
    expect(defaultThinkingEffortForModel(declared)).toBe('high');
    expect(defaultThinkingEffortForModel(withoutDefault)).toBe('medium');
    expect(defaultThinkingEffortForModel({ ...TEST_MODEL.spec, capability: { thinking: false }, thinking: undefined })).toBe('off');

    expect(resolveThinkingEffortForModel(' Max ', undefined, declared)).toBe('max');
    expect(resolveThinkingEffortForModel(undefined, { enabled: false }, declared)).toBe('off');
    expect(resolveThinkingEffortForModel(undefined, { effort: 'low' }, declared)).toBe('low');
    expect(resolveThinkingEffortForModel('high', { enabled: false }, declared)).toBe('high');
    expect(resolveThinkingEffortForModel(undefined, undefined, declared)).toBe('high');
    expect(resolveThinkingEffortForModel(undefined, undefined, withoutDefault)).toBe('medium');
    expect(resolveThinkingEffortForModel('max', undefined, declared, true)).toBe('high');
    expect(resolveThinkingEffortForModel('on', undefined, declared, true)).toBe('high');
    expect(resolveThinkingEffortForModel('off', undefined, declared, true)).toBe('off');

    const always = {
      ...declared,
      thinking: { supportEfforts: ['low', 'high'], alwaysThinking: true },
    };
    expect(resolveThinkingEffortForModel('off', undefined, always)).toBe('high');
    expect(resolveThinkingEffortForModel(undefined, { enabled: false, effort: 'low' }, always)).toBe('low');

    expect(resolveThinkingKeep(undefined, undefined, 'high')).toBe('all');
    expect(resolveThinkingKeep(undefined, undefined, 'off')).toBeUndefined();
    expect(resolveThinkingKeep('0', 'all', 'high')).toBeUndefined();
    expect(resolveThinkingKeep(undefined, 'none', 'high')).toBeUndefined();
    expect(resolveThinkingKeep('2', 'all', 'high')).toBe('2');
    expect(resolveThinkingKeep(undefined, '1', 'high')).toBe('1');
  });

  it('sends disabled thinking for off', () => {
    const request = kimiOpenAIProtocol.encode(modelWith({
      model: { ...TEST_MODEL, thinking: { effort: 'off' } },
    }));
    expect(record(request.params)['thinking']).toEqual({ type: 'disabled' });
  });

  it('sends the configured offEffort when thinking is off', () => {
    const request = openAIProtocol.encode(modelWith({
      model: {
        ...TEST_MODEL,
        spec: {
          ...TEST_MODEL.spec,
          thinking: { supportEfforts: ['low', 'high'], offEffort: 'none' },
        },
        thinking: { effort: 'off' },
      },
    }));
    expect(record(request.params)['reasoning_effort']).toBe('none');
  });

  it('sends nothing for on without a thinking strategy', () => {
    const request = openAIProtocol.encode(modelWith({
      model: { ...TEST_MODEL, thinking: { effort: 'on' } },
    }));
    expect(record(request.params)['reasoning_effort']).toBeUndefined();
    expect(record(request.params)['thinking']).toBeUndefined();
  });

  it('selects the outbound reasoning key from the requester option or inbound detection', () => {
    const messages = [
      createUserMessage('hi'),
      createAssistantMessage([
        { type: 'think', think: 'A', reasoningKey: 'reasoning_content' },
        { type: 'think', think: 'B' },
      ]),
    ];
    const request = openAIProtocol.encode(modelWith({
      model: { ...TEST_MODEL, thinking: { effort: 'off' } },
      messages,
      options: { reasoningKey: 'reasoning' },
    }));
    const assistant = records(record(request.params)['messages'])[1]!;
    expect(assistant['reasoning_content']).toBe('A');
    expect(assistant['reasoning']).toBe('B');
  });
});

describe('Google thinking levels', () => {
  it.each(['gemini-3-pro-preview', 'gemini-4-argon', 'gemini-helium'])(
    'encodes thinking as a level for %s',
    (name) => {
      const request = googleGenAIProtocol.encode(modelWith({
        model: {
          ...TEST_MODEL,
          spec: { ...TEST_MODEL.spec, name },
          thinking: { effort: 'high' },
        },
      }));
      expect(record(record(request.params)['config'])['thinkingConfig']).toEqual({
        includeThoughts: true,
        thinkingLevel: 'HIGH',
      });
    },
  );

  it.each(['gemini-3-pro-preview', 'gemini-helium'])(
    'encodes effort off for %s as MINIMAL with thoughts hidden',
    (name) => {
      const request = googleGenAIProtocol.encode(modelWith({
        model: {
          ...TEST_MODEL,
          spec: { ...TEST_MODEL.spec, name },
          thinking: { effort: 'off' },
        },
      }));
      expect(record(record(request.params)['config'])['thinkingConfig']).toEqual({
        includeThoughts: false,
        thinkingLevel: 'MINIMAL',
      });
    },
  );

  it.each(['gemini-helium', 'gemini-4-neon', 'gemini-4-hydrogen'])(
    'encodes xhigh and max as XHIGH for %s',
    (name) => {
      for (const effort of ['xhigh', 'max'] as const) {
        const request = googleGenAIProtocol.encode(modelWith({
          model: {
            ...TEST_MODEL,
            spec: { ...TEST_MODEL.spec, name },
            thinking: { effort },
          },
        }));
        expect(record(record(request.params)['config'])['thinkingConfig']).toEqual({
          includeThoughts: true,
          thinkingLevel: 'XHIGH',
        });
      }
    },
  );

  it.each(['gemini-4-carbon', 'gemini-3-pro-preview'])(
    'clamps xhigh to HIGH for %s',
    (name) => {
      const request = googleGenAIProtocol.encode(modelWith({
        model: {
          ...TEST_MODEL,
          spec: { ...TEST_MODEL.spec, name },
          thinking: { effort: 'xhigh' },
        },
      }));
      expect(record(record(request.params)['config'])['thinkingConfig']).toEqual({
        includeThoughts: true,
        thinkingLevel: 'HIGH',
      });
    },
  );

  it('rejects effort off for gemini-4 (thinking cannot be disabled)', async () => {
    const clientFactory = vi.fn(() => null);
    const { outcome } = await runGenerate(googleGenAIProtocol, {
      module: testModule({
        model: {
          ...TEST_MODEL,
          spec: { ...TEST_MODEL.spec, name: 'gemini-4-argon' },
          thinking: { effort: 'off' },
        },
      }),
      endpoint: { clientFactory },
    });

    expect(outcome).toMatchObject({
      type: 'failed',
      error: { kind: 'syntax', code: 'thinking_config', message: expect.stringContaining('always reasons') },
    });
    expect(clientFactory).not.toHaveBeenCalled();
  });

  const BUDGET_OFF = { includeThoughts: false, thinkingBudget: 0 };
  const BUDGET_LOW = { includeThoughts: true, thinkingBudget: 1024 };
  const BUDGET_MEDIUM = { includeThoughts: true, thinkingBudget: 4096 };
  const BUDGET_HIGH = { includeThoughts: true, thinkingBudget: 32_000 };
  const LEVEL_MINIMAL = { includeThoughts: false, thinkingLevel: 'MINIMAL' };
  const LEVEL_LOW = { includeThoughts: true, thinkingLevel: 'LOW' };
  const LEVEL_MEDIUM = { includeThoughts: true, thinkingLevel: 'MEDIUM' };
  const LEVEL_HIGH = { includeThoughts: true, thinkingLevel: 'HIGH' };
  const LEVEL_XHIGH = { includeThoughts: true, thinkingLevel: 'XHIGH' };
  const CANNOT_DISABLE = { error: 'thinking-cannot-disable' };

  function encodedThinkingConfig(
    name: string,
    effort: string,
    thinking?: ModelThinkingMetadata,
  ): unknown {
    try {
      const request = googleGenAIProtocol.encode(modelWith({
        model: { ...TEST_MODEL, spec: { ...TEST_MODEL.spec, name, thinking }, thinking: { effort } },
      }));
      return record(record(request.params)['config'])['thinkingConfig'];
    } catch (error) {
      if (error instanceof ThinkingConfigError) return { error: error.code };
      throw error;
    }
  }

  const withoutDeclaredEfforts = {
    'gemini-2.5-pro': { off: BUDGET_OFF, low: BUDGET_LOW, medium: BUDGET_MEDIUM, high: BUDGET_HIGH, xhigh: BUDGET_HIGH },
    'gemini-3-pro-preview': { off: LEVEL_MINIMAL, low: LEVEL_LOW, medium: LEVEL_MEDIUM, high: LEVEL_HIGH, xhigh: LEVEL_HIGH },
    'gemini-4-carbon': { off: CANNOT_DISABLE, low: LEVEL_LOW, medium: LEVEL_MEDIUM, high: LEVEL_HIGH, xhigh: LEVEL_HIGH },
    'gemini-4-neon': { off: CANNOT_DISABLE, low: LEVEL_LOW, medium: LEVEL_MEDIUM, high: LEVEL_HIGH, xhigh: LEVEL_XHIGH },
    'gemini-helium': { off: LEVEL_MINIMAL, low: LEVEL_LOW, medium: LEVEL_MEDIUM, high: LEVEL_HIGH, xhigh: LEVEL_XHIGH },
    'company-best': { off: BUDGET_OFF, low: BUDGET_LOW, medium: BUDGET_MEDIUM, high: BUDGET_HIGH, xhigh: BUDGET_HIGH },
  };

  it.each(
    Object.entries(withoutDeclaredEfforts).flatMap(([name, byEffort]) =>
      Object.entries(byEffort).map(([effort, expected]) => ({ name, effort, expected })),
    ),
  )('encodes $name with effort $effort from its name alone', ({ name, effort, expected }) => {
    expect(encodedThinkingConfig(name, effort)).toEqual(expected);
  });

  const EFFORTS_WITH_XHIGH = ['low', 'medium', 'high', 'xhigh'];
  const EFFORTS_WITHOUT_XHIGH = ['low', 'medium', 'high'];

  it.each([
    { name: 'company-best', supportEfforts: EFFORTS_WITH_XHIGH, effort: 'off', expected: LEVEL_MINIMAL },
    { name: 'company-best', supportEfforts: EFFORTS_WITH_XHIGH, effort: 'high', expected: LEVEL_HIGH },
    { name: 'company-best', supportEfforts: EFFORTS_WITH_XHIGH, effort: 'xhigh', expected: LEVEL_XHIGH },
    { name: 'company-best', supportEfforts: EFFORTS_WITH_XHIGH, effort: 'max', expected: LEVEL_XHIGH },
    { name: 'gemini-3-pro-preview', supportEfforts: EFFORTS_WITH_XHIGH, effort: 'xhigh', expected: LEVEL_XHIGH },
    { name: 'company-best', supportEfforts: EFFORTS_WITHOUT_XHIGH, effort: 'high', expected: LEVEL_HIGH },
    { name: 'gemini-4-neon', supportEfforts: EFFORTS_WITHOUT_XHIGH, effort: 'xhigh', expected: LEVEL_XHIGH },
    { name: 'company-best', supportEfforts: ['low', 'medium', 'high', ' xhigh '], effort: 'xhigh', expected: LEVEL_XHIGH },
    { name: 'company-best', supportEfforts: ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'], effort: 'xhigh', expected: LEVEL_XHIGH },
  ])(
    'encodes $name with effort $effort when it declares $supportEfforts',
    ({ name, supportEfforts, effort, expected }) => {
      expect(encodedThinkingConfig(name, effort, { supportEfforts })).toEqual(expected);
    },
  );

  it.each([
    { name: 'gemini-5-pro', effort: 'off', expected: LEVEL_MINIMAL },
    { name: 'gemini-5-pro', effort: 'low', expected: LEVEL_LOW },
    { name: 'gemini-5-pro', effort: 'medium', expected: LEVEL_MEDIUM },
    { name: 'gemini-5-pro', effort: 'high', expected: LEVEL_HIGH },
    { name: 'gemini-5-pro', effort: 'xhigh', expected: LEVEL_HIGH },
    { name: 'gemini-12-flash', effort: 'off', expected: LEVEL_MINIMAL },
    { name: 'gemini-12-flash', effort: 'high', expected: LEVEL_HIGH },
    { name: 'gemini-12-flash', effort: 'xhigh', expected: LEVEL_HIGH },
    { name: 'gemini-2.5-flash', effort: 'off', expected: BUDGET_OFF },
    { name: 'gemini-2.5-flash', effort: 'high', expected: BUDGET_HIGH },
  ])(
    'encodes $name with effort $effort from its name alone without declared efforts',
    ({ name, effort, expected }) => {
      expect(encodedThinkingConfig(name, effort)).toEqual(expected);
    },
  );

  it.each([
    { name: 'gemini-newcodename-x', effort: 'off', expected: LEVEL_MINIMAL },
    { name: 'gemini-newcodename-x', effort: 'low', expected: LEVEL_LOW },
    { name: 'gemini-newcodename-x', effort: 'medium', expected: LEVEL_MEDIUM },
    { name: 'gemini-newcodename-x', effort: 'high', expected: LEVEL_HIGH },
    { name: 'gemini-newcodename-x', effort: 'xhigh', expected: LEVEL_HIGH },
    { name: 'gemini-newcodename-x', effort: 'max', expected: LEVEL_HIGH },
    { name: 'company-next-model', effort: 'off', expected: LEVEL_MINIMAL },
    { name: 'company-next-model', effort: 'low', expected: LEVEL_LOW },
    { name: 'company-next-model', effort: 'medium', expected: LEVEL_MEDIUM },
    { name: 'company-next-model', effort: 'high', expected: LEVEL_HIGH },
    { name: 'company-next-model', effort: 'xhigh', expected: LEVEL_HIGH },
    { name: 'company-next-model', effort: 'max', expected: LEVEL_HIGH },
  ])(
    'encodes $name with effort $effort when it declares non-xhigh supportEfforts',
    ({ name, effort, expected }) => {
      expect(encodedThinkingConfig(name, effort, { supportEfforts: EFFORTS_WITHOUT_XHIGH })).toEqual(expected);
    },
  );

  it.each([
    { supportEfforts: [] },
    { supportEfforts: ['  '] },
  ])('keeps budget encoding for company-next-model when supportEfforts has no non-empty item ($supportEfforts)', ({ supportEfforts }) => {
    expect(encodedThinkingConfig('company-next-model', 'high', { supportEfforts })).toEqual(BUDGET_HIGH);
  });

  it.each([
    { name: 'gemini-2.5-pro', effort: 'off', expected: BUDGET_OFF },
    { name: 'gemini-2.5-pro', effort: 'low', expected: BUDGET_LOW },
    { name: 'gemini-2.5-pro', effort: 'medium', expected: BUDGET_MEDIUM },
    { name: 'gemini-2.5-pro', effort: 'high', expected: BUDGET_HIGH },
    { name: 'gemini-2.5-pro', effort: 'xhigh', expected: BUDGET_HIGH },
    { name: 'Gemini-2.5-Pro', effort: 'high', expected: BUDGET_HIGH },
    { name: 'gemini-2.5-flash', effort: 'high', expected: BUDGET_HIGH },
  ])(
    'keeps budget encoding for legacy budget model $name with non-xhigh supportEfforts at effort $effort',
    ({ name, effort, expected }) => {
      expect(encodedThinkingConfig(name, effort, { supportEfforts: EFFORTS_WITHOUT_XHIGH })).toEqual(expected);
    },
  );

  it('encodes xhigh as XHIGH for gemini-2.5-pro only when it declares xhigh', () => {
    expect(encodedThinkingConfig('gemini-2.5-pro', 'xhigh', { supportEfforts: EFFORTS_WITH_XHIGH })).toEqual(LEVEL_XHIGH);
  });

  it.each([
    { offEffort: 'minimal', expected: LEVEL_MINIMAL },
    { offEffort: 'low', expected: { includeThoughts: false, thinkingLevel: 'LOW' } },
    { offEffort: 'medium', expected: { includeThoughts: false, thinkingLevel: 'MEDIUM' } },
    { offEffort: 'high', expected: { includeThoughts: false, thinkingLevel: 'HIGH' } },
    { offEffort: ' LOW ', expected: { includeThoughts: false, thinkingLevel: 'LOW' } },
  ])('encodes effort off using declared offEffort $offEffort', ({ offEffort, expected }) => {
    expect(encodedThinkingConfig('gemini-3-pro-preview', 'off', { offEffort })).toEqual(expected);
  });

  it('prefers a declared offEffort over alwaysThinking when encoding effort off', () => {
    expect(encodedThinkingConfig('gemini-4-carbon', 'off', { alwaysThinking: true, offEffort: 'low' })).toEqual({
      includeThoughts: false,
      thinkingLevel: 'LOW',
    });
  });

  it.each(['gemini-3-pro-preview', 'company-next-model'])(
    'rejects effort off with thinking-cannot-disable when alwaysThinking is true on %s',
    (name) => {
      expect(
        encodedThinkingConfig(name, 'off', { alwaysThinking: true, supportEfforts: EFFORTS_WITHOUT_XHIGH }),
      ).toEqual(CANNOT_DISABLE);
    },
  );
});
