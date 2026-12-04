import { providerHttpError } from '../../harness/index';
import type {
  Message,
  StreamedMessagePart,
  ToolDescription as Tool,
} from '@moonshot-ai/core/llm/message';
import { emptyUsage } from '@moonshot-ai/core/llm/usage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentLLMRequestSource } from '#/agent/usage/usage';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';
import { errorFromLlmMessage } from '#/provider-catalog/errors';
import { llmRequesterLastMeasuredRequestKey } from '#/features/cacheBreak/cacheBreakObservation';
import { IAgentLoopService } from '#/agent/loop/loop';
import { subscribeLegacyTurnEvents } from '#/agent/loop/legacyTurnEventProjector';
import { IAgentStateService } from '#/agent/state/agentState';
import { IEventBus } from '#/app/event/eventBus';
import { ISessionTokenCountingService } from '#/session/tokenCounting/sessionTokenCounting';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import type { ILogger as Logger, LogPayload } from '#/_base/log/log';
import {
  configServices,
  createTestAgent,
  findGenerateCallPrefixBreak,
  llmGenerateServices,
  logServices,
  createMockProvider,
  telemetryServices,
  type TestAgentContext,
} from '../../harness';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';

interface CapturedLogEntry {
  readonly level: 'error' | 'warn' | 'info' | 'debug';
  readonly message: string;
  readonly payload: LogPayload | undefined;
}

function captureLogs(): { logger: Logger; entries: CapturedLogEntry[] } {
  const entries: CapturedLogEntry[] = [];
  const capture =
    (level: CapturedLogEntry['level']) => (message: string, payload?: LogPayload) => {
      entries.push({ level, message, payload });
    };
  const logger: Logger = {
    error: capture('error'),
    warn: capture('warn'),
    info: capture('info'),
    debug: capture('debug'),
    child: () => logger,
  };
  return { logger, entries };
}

describe('LLMRequester service migration coverage', () => {
  describe('wire observability records', () => {
    let ctx: TestAgentContext;
    let llmRequester: IAgentLoopService;
    let shouldVerifyResume = true;

    const requestTools: readonly Tool[] = [
      {
        name: 'Lookup',
        description: 'Look up a short test value.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
      {
        name: 'DeferredLookup',
        description: 'Loaded on demand, not sent in top-level tools.',
        parameters: {
          type: 'object',
          properties: {},
        },
        deferred: true,
      },
      {
        name: 'ReadMediaFile',
        description: 'Hidden from a model without media input.',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    ];

    beforeEach(() => {
      shouldVerifyResume = true;
      ctx = createTestAgent();
      llmRequester = ctx.get(IAgentLoopService);
    });

    afterEach(async () => {
      try {
        if (shouldVerifyResume) await ctx.expectResumeMatches();
      } finally {
        await ctx.dispose();
      }
    });

    it('records one tools snapshot per unique provider-visible tool table and captures each outbound call', async () => {
      ctx.configure({
        modelCapabilities: {
          image_in: false,
          video_in: false,
          audio_in: false,
          thinking: false,
          tool_use: true,
          maxContextSize: 128_000,
          dynamically_loaded_tools: true,
        },
      });
      ctx.mockNextResponse({ type: 'text', text: 'first response' });
      await requestCore(llmRequester, {
        messages: [userMessage('first direct request')],
        systemPrompt: 'request-specific system',
        tools: requestTools,
        source: {
          type: 'operation',
          requestKind: 'direct_test',
          logFields: { turnStep: '7.2', droppedCount: 3 },
        },
      });
      ctx.expectCacheBreak('the test sends two unrelated requests through the requester', { at: 'history' });
      ctx.mockNextResponse({ type: 'text', text: 'second response' });
      await requestCore(llmRequester, {
        messages: [userMessage('second direct request')],
        systemPrompt: 'request-specific system',
        tools: requestTools,
        source: {
          type: 'operation',
          requestKind: 'direct_test',
          logFields: { turnStep: '7.3' },
        },
      });

      const snapshots = wireEvents(ctx, 'llm.tools_snapshot');
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]?.args).toMatchObject({
        hash: expect.any(String),
        tools: [
          {
            name: 'Lookup',
            description: 'Look up a short test value.',
            parameters: requestTools[0]!.parameters,
          },
        ],
      });
      expect(JSON.stringify(snapshots[0]?.args)).not.toContain('DeferredLookup');
      expect(JSON.stringify(snapshots[0]?.args)).not.toContain('ReadMediaFile');
      expect(ctx.llmCalls).toHaveLength(2);
      expect(ctx.llmCalls.map((call) => call.tools.map((tool) => tool.name))).toEqual([
        ['Lookup'],
        ['Lookup'],
      ]);
      expect(ctx.llmCalls.map((call) => call.systemPrompt)).toEqual([
        'request-specific system',
        'request-specific system',
      ]);
      expect(ctx.llmCalls.map((call) => call.history.map((message) => message.role))).toEqual([
        ['user'],
        ['user'],
      ]);
    });

    it('sends the resolved Kimi thinking keep default to the provider when thinking is enabled', async () => {
      await ctx.dispose();
      let thinking: unknown;
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async (request, signal) => {
          const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
          thinking = options?.thinking;
          return {
            id: 'thinking-response',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], toolCalls: [] },
            usage: emptyUsage(),
            finishReason: 'completed',
            rawFinishReason: 'stop',
          };
        })),
      );
      llmRequester = ctx.get(IAgentLoopService);
      ctx.configure({
        modelCapabilities: {
          image_in: false,
          video_in: false,
          audio_in: false,
          thinking: true,
          tool_use: true,
          maxContextSize: 1_000_000,
        },
      });
      ctx.get(IAgentLoopService).update({ thinkingLevel: 'high' });

      await requestCore(llmRequester);

      expect(thinking).toMatchObject({ effort: 'on', keep: 'all' });
    });

    it('sends the env-forced Kimi effort to the provider', async () => {
      await ctx.dispose();
      vi.stubEnv('KIMI_MODEL_THINKING_EFFORT', 'max');
      let thinking: unknown;
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async (request, signal) => {
          const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
          thinking = options?.thinking;
          return {
            id: 'forced-thinking-response',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], toolCalls: [] },
            usage: emptyUsage(),
            finishReason: 'completed',
            rawFinishReason: 'stop',
          };
        })),
      );
      llmRequester = ctx.get(IAgentLoopService);
      ctx.configure({
        modelCapabilities: {
          image_in: false,
          video_in: false,
          audio_in: false,
          thinking: true,
          tool_use: true,
          maxContextSize: 1_000_000,
        },
      });
      const profile = ctx.get(IAgentLoopService);
      profile.update({ thinkingLevel: 'high' });
      expect(profile.data().thinkingLevel).toBe('on');
      expect(profile.resolveModelContext().thinkingLevel).toBe('max');

      await requestCore(llmRequester);

      expect(thinking).toMatchObject({ effort: 'max' });
    });

    it('records strict projection resends as separate outbound requests', async () => {
      await ctx.dispose();
      let calls = 0;
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async () => {
          calls += 1;
          if (calls === 1) {
            return providerHttpError(400, 'tool_use ids must be unique')
          }
          return {
            id: 'strict-response',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'strict ok' }],
              toolCalls: [],
            },
            usage: emptyUsage(),
            finishReason: 'completed',
            rawFinishReason: 'stop',
          };
        })),
      );
      llmRequester = ctx.get(IAgentLoopService);

      await requestCore(llmRequester);

      expect(calls).toBe(2);
    });

    it('emits cache break with loop-assigned identifiers and per-agent baselines', async () => {
      shouldVerifyResume = false;
      await ctx.dispose();
      const records: TelemetryRecord[] = [];
      const cacheReads = [10000, 5000, 10000, 5000, 1000, 5000, 0, 0, 100, 10000, 1000] as const;
      let calls = 0;
      const provider = createMockProvider(async () => {
        const index = calls++;
        if (index === 6) throw new Error('forced side failure');
        return {
          id: `response-${index + 1}`,
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: `response-${index + 1}` }],
            toolCalls: [],
          },
          usage: index === 7
            ? emptyUsage()
            : {
                inputOther: 100,
                output: 50,
                inputCacheRead: cacheReads[index]!,
                inputCacheCreation: 0,
              },
          finishReason: 'completed',
          rawFinishReason: 'stop',
          requestId: `trace-${index + 1}`,
        };
      });
      ctx = createTestAgent(
        llmGenerateServices(provider),
        telemetryServices(recordingTelemetry(records)),
      );

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first main turn' }] });
      await ctx.untilTurnEnd();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second main turn' }] });
      await ctx.untilTurnEnd();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'third main turn' }] });
      await ctx.untilTurnEnd();

      const lifecycle = ctx.get(IAgentLifecycleService);
      const childContext = await lifecycle.create({
        agentId: 'agent-child',
        binding: { profile: 'coder', model: 'mock-model' },
      });
      const childLoop = lifecycle
        .handleOf(childContext.agentId)!
        .accessor.get(IAgentLoopService);
      const runChildTurn = async (text: string): Promise<void> => {
        const { id } = childLoop.submit({
          role: 'user',
          content: [{ type: 'text', text }],
          attributes: { origin: { kind: 'user' } },
        });
        expect((await childLoop.waitPrompt(id, 'settled')).state).toBe('completed');
      };
      provider.expectCacheBreak(
        'the test harness keeps the wire records of every agent in one log, so the subagent restores the main conversation and sends it under its own system prompt',
        { at: 'header' },
      );
      await runChildTurn('child first turn');
      await runChildTurn('child second turn');

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'fourth main turn' }] });
      await ctx.untilTurnEnd();

      const mainLoop = ctx.get(IAgentLoopService);
      const measuredBaseline = () => ctx.get(IAgentStateService).get(llmRequesterLastMeasuredRequestKey);
      expect(measuredBaseline()?.traceId).toBe('trace-6');
      await expect(
        requestCore(mainLoop, { source: { type: 'operation', requestKind: 'direct_test' } }),
      ).rejects.toMatchObject({ name: 'APIConnectionError' });
      expect(measuredBaseline()?.traceId).toBe('trace-6');
      const aborted = new AbortController();
      aborted.abort();
      await expect(requestCore(mainLoop, {}, undefined, aborted.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(measuredBaseline()?.traceId).toBe('trace-6');
      await requestCore(mainLoop, { source: { type: 'operation', requestKind: 'direct_test' } });
      expect(measuredBaseline()?.traceId).toBe('trace-6');

      provider.expectCacheBreak('clearing history resets the conversation before the fifth main turn', { at: 'history' });
      expect(mainLoop.replaceHistory([], 'clear')).toBe(true);
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'fifth main turn' }] });
      await ctx.untilTurnEnd();
      expect(measuredBaseline()).toMatchObject({ traceId: 'trace-9', contextRevision: 1 });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'sixth main turn' }] });
      await ctx.untilTurnEnd();
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'seventh main turn' }] });
      await ctx.untilTurnEnd();

      const events = records.filter((record) => record.event === 'cache_break_detected');
      expect(events).toHaveLength(4);
      expect(events.map((record) => record.properties?.['agent_id'])).toEqual([
        'main',
        'agent-child',
        'main',
        'main',
      ]);
      expect(events[0]?.properties).toMatchObject({
        agent_id: 'main',
        turn_id: 1,
        step_no: 1,
        request_id: 'trace-2',
        trace_id: 'trace-2',
        prev_turn_id: 0,
        prev_step_no: 1,
        prev_trace_id: 'trace-1',
        prev_input_cache_read: 10000,
        curr_input_cache_read: 5000,
        tools_match: true,
        system_prompt_match: true,
        history_prefix_match: true,
      });
      expect(events[1]?.properties).toMatchObject({
        agent_id: 'agent-child',
        turn_id: 4,
        step_no: 1,
        request_id: 'trace-5',
        trace_id: 'trace-5',
        prev_turn_id: 3,
        prev_step_no: 1,
        prev_trace_id: 'trace-4',
        prev_input_cache_read: 5000,
        curr_input_cache_read: 1000,
      });
      expect(events[2]?.properties).toMatchObject({
        agent_id: 'main',
        turn_id: 3,
        step_no: 1,
        request_id: 'trace-6',
        trace_id: 'trace-6',
        prev_turn_id: 2,
        prev_step_no: 1,
        prev_trace_id: 'trace-3',
        prev_input_cache_read: 10000,
        curr_input_cache_read: 5000,
      });
      expect(events[3]?.properties).toMatchObject({
        agent_id: 'main',
        request_id: 'trace-11',
        trace_id: 'trace-11',
        prev_trace_id: 'trace-10',
        prev_input_cache_read: 10000,
        curr_input_cache_read: 1000,
        tools_match: true,
        system_prompt_match: true,
        history_prefix_match: true,
      });
    });

  });

  describe('tool-call deltas', () => {
    let ctx: TestAgentContext;
    let profile: IAgentLoopService;

    beforeEach(() => {
      ctx = createTestAgent();
      profile = ctx.get(IAgentLoopService);
      profile.update({ activeToolNames: ['Lookup'] });
    });

    afterEach(async () => {
      try {
        await ctx.expectResumeMatches();
      } finally {
        await ctx.dispose();
      }
    });

    it('preserves indexed tool-call deltas through AgentLoopService protocol events', async () => {
      const deltas: Array<Record<string, unknown>> = [];
      subscribeLegacyTurnEvents(ctx.get(IEventBus), {
        agentId: 'main',
        onEvent: (event) => {
          if (event.type !== 'tool.call.delta') return;
          const { type: _type, ...fields } = event;
          deltas.push(fields);
        },
      });
      await ctx.rpc.setPermission({ mode: 'auto' });
      await ctx.rpc.registerTool({
        name: 'Lookup',
        description: 'Look up a short test value.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
          additionalProperties: false,
        },
      });

      ctx.mockNextProviderResponse({
        parts: [
          { type: 'tool_call_part', argumentsPart: '{"query"', index: 0 },
          {
            type: 'function',
            id: 'call_lookup',
            name: 'Lookup',
            arguments: null,
            _streamIndex: 0,
          },
          { type: 'tool_call_part', argumentsPart: ':"moon"}', index: 0 },
        ],
        finishReason: 'tool_calls',
      });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Look up moon' }] });

      await ctx.untilToolCall({
        content: 'moon-result',
        output: 'moon-result',
      });

      expect(deltas[0]).toEqual({ time: expect.any(Number), agentId: 'main', turnId: 0, toolCallId: 'call_lookup', name: 'Lookup', argumentsPart: '' });
      const pieces = deltas.slice(1);
      expect(pieces.length).toBeGreaterThan(1);
      for (const piece of pieces) {
        expect(piece).toEqual({ time: expect.any(Number), agentId: 'main', turnId: 0, toolCallId: 'call_lookup', argumentsPart: expect.any(String) });
      }
      expect(pieces.map((piece) => piece['argumentsPart']).join('')).toBe('{"query":"moon"}');
      expect(protocolEvents(ctx, 'toolCall').at(-1)?.args).toEqual({
        turnId: 0,
        toolCallId: 'call_lookup',
        args: { query: 'moon' },
      });

      ctx.mockNextResponse({ type: 'text', text: 'The lookup result is moon-result.' });
      await ctx.untilTurnEnd();
    });

  });

  describe('request failure logging', () => {
    let ctx: TestAgentContext | undefined;

    afterEach(async () => {
      if (ctx === undefined) return;
      try {
        await ctx.expectResumeMatches();
      } finally {
        await ctx.dispose();
        ctx = undefined;
      }
    });

    it('logs request failures without request payloads or stacks', async () => {
      const entries: unknown[] = [];
      const logger: Logger = {
        warn: (_message: string, payload?: LogPayload) => entries.push(payload),
        error: () => undefined,
        info: () => undefined,
        debug: () => undefined,
        child: () => logger,
      };
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async () => {
          throw new Error('temporary provider failure');
        })),
        logServices(logger),
      );
      const llmRequester = ctx.get(IAgentLoopService);

      await expect(
        requestCore(llmRequester, {
          source: {
            type: 'operation',
            requestKind: 'direct_test',
            logFields: { turnStep: '0.1' },
          },
        }),
      ).rejects.toMatchObject({ message: 'temporary provider failure' });

      expect(entries).toEqual([
        expect.objectContaining({
          requestKind: 'direct_test',
          turnStep: '0.1',
          model: expect.any(String),
          errorName: 'Error',
          errorMessage: 'temporary provider failure',
        }),
      ]);
      expect(JSON.stringify(entries)).not.toContain('messages');
      expect(JSON.stringify(entries)).not.toContain('stack');
    });

    it('fails a retryable provider error on the first attempt — retries are the loop\u2019s concern', async () => {
      let calls = 0;
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async () => {
          calls += 1;
          throw new Error('terminated');
        })),
      );
      const llmRequester = ctx.get(IAgentLoopService);

      await expect(requestCore(llmRequester)).rejects.toMatchObject({
        name: 'APIConnectionError',
      });
      expect(calls).toBe(1);
    });

    it('tracks api_error with the v1 wire shape (model id, alias, protocol, status code)', async () => {
      const records: TelemetryRecord[] = [];
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async () => {
          return providerHttpError(429, 'rate limited')
        })),
        telemetryServices(recordingTelemetry(records)),
      );
      const llmRequester = ctx.get(IAgentLoopService);

      await expect(requestCore(llmRequester)).rejects.toMatchObject({
        name: 'APIProviderRateLimitError',
      });

      expect(records).toContainEqual({
        event: 'api_error',
        properties: expect.objectContaining({
          error_type: 'rate_limit',
          agent_id: 'main',
          model: 'mock-model',
          alias: 'mock-model',
          provider_type: 'kimi',
          protocol: 'openai',
          retryable: expect.any(Boolean),
          duration_ms: expect.any(Number),
          status_code: 429,
        }),
      });
    });

    it('tags api_error with turn_id and request_kind from the request source', async () => {
      const records: TelemetryRecord[] = [];
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async () => {
          throw new Error('terminated');
        })),
        telemetryServices(recordingTelemetry(records)),
      );
      const llmRequester = ctx.get(IAgentLoopService);

      await expect(
        requestCore(llmRequester, { source: { type: 'turn', turnId: 3, step: 1 } }),
      ).rejects.toMatchObject({ name: 'APIConnectionError' });
      await expect(
        requestCore(llmRequester, {
          source: { type: 'operation', turnId: 7, requestKind: 'full_compaction' },
        }),
      ).rejects.toMatchObject({ name: 'APIConnectionError' });

      expect(records).toContainEqual({
        event: 'api_error',
        properties: expect.objectContaining({
          error_type: 'network',
          turn_id: 3,
          request_kind: 'turn',
        }),
      });
      expect(records).toContainEqual({
        event: 'api_error',
        properties: expect.objectContaining({
          error_type: 'network',
          turn_id: 7,
          request_kind: 'full_compaction',
        }),
      });
    });
  });

  describe('request timing and budget', () => {
    let ctx: TestAgentContext;
    let llmRequester: IAgentLoopService;
    let profile: IAgentLoopService;
    let requestMaxTokens: unknown;
    let logEntries: CapturedLogEntry[];

    beforeEach(() => {
      requestMaxTokens = undefined;
      const { logger, entries } = captureLogs();
      logEntries = entries;
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async (request, signal) => {
          const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
          requestMaxTokens = options?.maxOutputTokens;
          
          return {
            id: 'response-1',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'timed' }],
              toolCalls: [],
            },
            usage: emptyUsage(),
            finishReason: 'completed',
            rawFinishReason: 'stop',
          };
        })),
        configServices(() => ({
          defaultModel: 'deepseek/deepseek-v4-flash',
          providers: {
            deepseek: {
              type: 'openai',
              apiKey: 'test-key',
              baseUrl: 'https://api.deepseek.example/v1',
            },
          },
          models: {
            'deepseek/deepseek-v4-flash': {
              provider: 'deepseek',
              model: 'deepseek-v4-flash',
              maxContextSize: 1_000_000,
              maxOutputSize: 384_000,
              capabilities: ['tool_use'],
            },
          },
        })),
        logServices(logger),
      );
      llmRequester = ctx.get(IAgentLoopService);
      profile = ctx.get(IAgentLoopService);
      profile.update({
        modelAlias: 'deepseek/deepseek-v4-flash',
        systemPrompt: 'system',
        thinkingLevel: 'off',
      });
    });

    afterEach(async () => {
      try {
        await ctx.expectResumeMatches();
      } finally {
        await ctx.dispose();
      }
    });

    it('emits stream timing and applies the model output budget through IAgentLoopService', async () => {
      const { parts, finish } = await collectLLMRequest((onPart) =>
        requestCore(llmRequester, undefined, onPart),
      );

      expect(requestMaxTokens).toBe(384_000);
      expect(parts).toContainEqual({ type: 'text', text: 'timed' });
      expect(finish).toMatchObject({
        usage: emptyUsage(),
        messageId: 'response-1',
        finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      });
      expect(finish.timing).toEqual(
        expect.objectContaining({
          firstTokenLatencyMs: expect.any(Number),
          streamDurationMs: expect.any(Number),
        }),
      );
    });

    it('logs successful LLM responses with caller-provided request fields', async () => {
      await collectLLMRequest((onPart) =>
        requestCore(llmRequester, 
          {
            source: {
              type: 'operation',
              requestKind: 'direct_test',
              logFields: { turnStep: '0.1' },
            },
          },
          onPart,
        ),
      );

      const responseLogs = logEntries.filter((entry) => entry.message === 'llm response');
      expect(responseLogs).toHaveLength(1);
      const payload = responseLogs[0]?.payload as Record<string, unknown>;
      expect(payload).toMatchObject({
        requestKind: 'direct_test',
        turnStep: '0.1',
        ttftMs: expect.any(Number),
        streamDurationMs: expect.any(Number),
        outputTokens: expect.any(Number),
        serverDecodeMs: expect.any(Number),
        clientConsumeMs: expect.any(Number),
      });
      expect(payload).toHaveProperty('requestBuildMs', expect.any(Number));
      expect(payload).toHaveProperty('serverFirstTokenMs', expect.any(Number));
    });

    it('applies a per-request output budget override', async () => {
      await requestCore(llmRequester, { maxOutputSize: 123_000 });

      expect(requestMaxTokens).toBe(123_000);
    });

    it('carries kosong decode accounting and reports the TTFT split with a dispatch boundary', async () => {
      const { finish } = await collectLLMRequest((onPart) =>
        requestCore(llmRequester, undefined, onPart),
      );
      const timing = finish.timing;

      expect(timing?.firstTokenLatencyMs).toBeGreaterThanOrEqual(0);
      expect(timing?.serverDecodeMs).toBeGreaterThanOrEqual(0);
      expect(timing?.clientConsumeMs).toBeGreaterThanOrEqual(0);
      expect(timing?.requestBuildMs).toEqual(expect.any(Number));
      expect(timing?.serverFirstTokenMs).toEqual(expect.any(Number));
    });
  });

  describe('per-turn intent handoff', () => {
    let ctx: TestAgentContext;
    let llmRequester: IAgentLoopService;
    let capturedCacheKey: unknown;

    beforeEach(() => {
      capturedCacheKey = undefined;
      ctx = createTestAgent(
        llmGenerateServices(createMockProvider(async (request, signal) => {
          const options = {
        signal,
        cacheKey: request.model.cacheKey,
        sampling: request.model.sampling,
        thinking: request.model.thinking,
        maxOutputTokens: request.model.maxOutputTokens,
        maxContextSize: request.model.spec.maxContextSize,
        usedTokens: request.content.usedTokens,
      };
          capturedCacheKey = options?.cacheKey;
          return {
            id: 'response-1',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'intent' }],
              toolCalls: [],
            },
            usage: emptyUsage(),
            finishReason: 'completed',
            rawFinishReason: 'stop',
          };
        })),
      );
      llmRequester = ctx.get(IAgentLoopService);
    });

    afterEach(async () => {
      try {
        await ctx.expectResumeMatches();
      } finally {
        await ctx.dispose();
      }
    });

    it('forwards the session id as the per-turn cache-key intent', async () => {
      await requestCore(llmRequester);

      expect(capturedCacheKey).toBe('test-session');
    });
  });

  describe('media recovery across turns', () => {
    function countMedia(history: readonly Message[]): number {
      return history
        .flatMap((message) => message.content)
        .filter((part) => part.type === 'image_url' || part.type === 'video_url').length;
    }

    it.each([
      {
        recovery: 'media-degraded',
        response: providerHttpError(413, 'Request Entity Too Large'),
        keptMedia: 2,
      },
      {
        recovery: 'media-stripped',
        response: providerHttpError(400, 'unsupported image format: image/avif is not supported'),
        keptMedia: 0,
      },
    ])(
      'starts the next turn as a prefix extension of the $recovery request the previous turn settled on',
      async ({ response, keptMedia }) => {
        const ctx = createTestAgent();
        try {
          ctx.configure({
            provider: {
              type: 'kimi',
              apiKey: 'test-key',
              baseUrl: 'https://api.example/v1',
              model: 'kimi-code',
            },
            modelCapabilities: {
              image_in: true,
              video_in: true,
              audio_in: false,
              thinking: true,
              tool_use: true,
              maxContextSize: 256_000,
            },
          });
          ctx.appendRichToolExchange();
          ctx.appendRichToolExchange();
          const measuredMediaCounts: number[] = [];
          const tokenCounting = ctx.get(ISessionTokenCountingService);
          const measured = tokenCounting.measured.bind(tokenCounting);
          vi.spyOn(tokenCounting, 'measured').mockImplementation((agent, input, output, usage) => {
            measuredMediaCounts.push(countMedia(input));
            measured(agent, input, output, usage);
          });
          ctx.mockNextProviderResponse(response);
          ctx.mockNextResponse({ type: 'text', text: 'First answer.' });
          await ctx.rpc.prompt({ input: [{ type: 'text', text: 'describe the media' }] });
          await ctx.untilTurnEnd();
          expect(measuredMediaCounts[0]).toBe(keptMedia);
          ctx.mockNextResponse({ type: 'text', text: 'Second answer.' });
          await ctx.rpc.prompt({ input: [{ type: 'text', text: 'and now?' }] });
          await ctx.untilTurnEnd();

          const [rejected, settled, nextTurn] = ctx.llmCalls;
          expect(countMedia(rejected!.history)).toBeGreaterThan(2);
          expect(countMedia(settled!.history)).toBe(keptMedia);
          expect(findGenerateCallPrefixBreak(settled!, nextTurn!)).toBeUndefined();
          expect(ctx.llmCalls).toHaveLength(3);
          expect(ctx.promptCache().slice(0, 3)).toMatchObject([
            { rejected: true },
            { rejected: false, break: undefined },
            { rejected: false, baseline: 1, break: undefined },
          ]);

          const mediaMessage = (value: string): Message => ({
            role: 'user',
            content: [{ type: 'image_url', imageUrl: { url: `data:image/png;base64,${value}` } }],
          });
          ctx.mockNextProviderResponse(providerHttpError(413, 'Request Entity Too Large'));
          ctx.mockNextResponse({ type: 'text', text: 'Independent request.' });
          ctx.mockNextResponse({ type: 'text', text: 'Recovered request.' });
          ctx.expectCacheBreak('the test sends its own media requests through the requester', { at: 'history' });
          ctx.expectCacheBreak('media recovery replaces the image the next request sent', { at: 'history' });
          await Promise.all([
            requestCore(ctx.get(IAgentLoopService), { messages: [mediaMessage('AAAA')] }),
            requestCore(ctx.get(IAgentLoopService), { messages: [mediaMessage('BBBB')] }),
          ]);
          const sideCalls = ctx.llmCalls.slice(3);
          expect(sideCalls.map((call) => countMedia(call.history)).toSorted()).toEqual([0, 1, 1]);
          expect(ctx.llmCalls).toHaveLength(6);

          const loop = ctx.get(IAgentLoopService) as IAgentLoopService & {
            resetLoop(): Promise<void>;
          };
          await loop.resetLoop();
          ctx.expectCacheBreak('resetLoop clears reusable media recovery entries', { at: 'history' });
          ctx.mockNextResponse({ type: 'text', text: 'After reset.' });
          await ctx.rpc.prompt({ input: [{ type: 'text', text: 'fresh recovery memory' }] });
          await ctx.untilTurnEnd();

          expect(countMedia(ctx.llmCalls.at(-1)!.history)).toBeGreaterThan(2);
          expect(ctx.llmCalls).toHaveLength(7);
        } finally {
          await ctx.dispose();
        }
      },
    );
  });

});

type ProtocolEvent = Extract<
  TestAgentContext['allEvents'][number],
  { readonly type: '[rpc]' }
>;

type WireEvent = Extract<
  TestAgentContext['allEvents'][number],
  { readonly type: '[wire]' }
>;

function protocolEvents(
  ctx: TestAgentContext,
  eventName: string,
): readonly ProtocolEvent[] {
  return ctx.allEvents.filter(
    (event): event is ProtocolEvent => event.type === '[rpc]' && event.event === eventName,
  );
}

function wireEvents(
  ctx: TestAgentContext,
  eventName: string,
): readonly WireEvent[] {
  return ctx.allEvents.filter(
    (event): event is WireEvent => event.type === '[wire]' && event.event === eventName,
  );
}

function userMessage(text: string) {
  return { role: 'user' as const, content: [{ type: 'text' as const, text }] };
}

interface RequestOverrides {
  readonly messages?: readonly Message[];
  readonly tools?: readonly Tool[];
  readonly systemPrompt?: string;
  readonly source?: AgentLLMRequestSource;
  readonly maxOutputSize?: number;
}

async function requestCore(
  loop: IAgentLoopService,
  overrides: RequestOverrides = {},
  onPart: (part: StreamedMessagePart) => void = () => {},
  signal = new AbortController().signal,
) {
  const source: AgentLLMRequestSource = overrides.source ?? { type: 'operation' };
  await loop.start();
  const maxOutputTokens = overrides.maxOutputSize === undefined
    ? undefined
    : loop.resolveMaxOutputTokens(overrides.maxOutputSize);
  const outcome = await loop.requester.generate(
    {
      ...(maxOutputTokens === undefined ? {} : { model: { maxOutputTokens } }),
      content: { ...(overrides.messages === undefined ? {} : { messages: overrides.messages }) },
      profile: { systemPrompt: overrides.systemPrompt, tools: overrides.tools },
      policy: { retry: { maxAttemptsPerStep: 1 } },
      attributes: {
        ...(source.type === 'turn'
          ? { kind: 'loop' as const }
          : source.requestKind === undefined
            ? {}
            : { kind: source.requestKind }),
        ...(source.turnId === undefined ? {} : { turnId: source.turnId }),
        ...(source.type === 'turn' && source.step !== undefined ? { step: source.step } : {}),
        ...(source.logFields === undefined ? {} : { logFields: source.logFields }),
      },
    },
    {
      signal,
      onEvent: (event) => {
        if (event.type === 'llm.delta.part') onPart(event.part);
      },
    },
  );
  if (outcome.type === 'failed') throw errorFromLlmMessage(outcome.error, outcome.diagnostics);
  if (outcome.type === 'aborted') {
    const message = outcome.reason instanceof Error ? outcome.reason.message : 'The operation was aborted.';
    throw new DOMException(message, 'AbortError');
  }
  return outcome;
}

async function collectLLMRequest(
  request: (onPart: (part: StreamedMessagePart) => void) => Promise<Extract<LlmOutcome, { type: 'done' }>>,
): Promise<{ parts: StreamedMessagePart[]; finish: Extract<LlmOutcome, { type: 'done' }> }> {
  const parts: StreamedMessagePart[] = [];
  const finish = await request((part) => {
    parts.push(part);
  });
  return { parts, finish };
}
