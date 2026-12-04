import { call, httpError, networkError, say, withResponseId, withUsage, type ViewMessage } from '@moonshot-ai/testkit/model';
import type {
  Message,
  StreamedMessagePart,
  ToolDescription as Tool,
} from '@moonshot-ai/core/llm/message';
import { grandTotal } from '@moonshot-ai/core/llm/usage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentLLMRequestSource } from '#/features/usage/agent/usage';
import type { LlmOutcome, LlmRunEvent } from '@moonshot-ai/core/llm/response';
import { errorFromLlmMessage } from '#/features/providerCatalog/catalog/errors';
import { llmRequesterLastMeasuredRequestKey } from '#/features/cacheBreak/cacheBreakObservation';
import { IAgentLoopService } from '#/agent/loop/loop';
import { subscribeLegacyTurnEvents } from '#/agent/loop/legacyTurnEventProjector';
import { IAgentStateService } from '#/agent/state/agentState';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import type { ILogger as Logger, LogPayload } from '#/_base/log/log';
import {
  configServices,
  logServices,
  openTestAgent,
  telemetryServices,
  useTestkitModel,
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
  const model = useTestkitModel();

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

    beforeEach(async () => {
      shouldVerifyResume = true;
      ctx = await openTestAgent({ model: model() });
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
      model().script(say('first response'));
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
      model().expectCacheBreak('the test sends two unrelated requests through the requester', { at: 'history' });
      model().script(say('second response'));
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
      const requests = model().requests();
      expect(requests).toHaveLength(2);
      expect(requests.map((request) => request.view.tools.map((tool) => tool.name))).toEqual([
        ['Lookup'],
        ['Lookup'],
      ]);
      expect(requests.map((request) => request.view.system)).toEqual([
        'request-specific system',
        'request-specific system',
      ]);
      expect(requests.map((request) => request.view.messages.filter((message) => message.role !== 'system').map((message) => message.role))).toEqual([
        ['user'],
        ['user'],
      ]);
    });

    it('sends the resolved Kimi thinking keep default to the provider when thinking is enabled', async () => {
      await ctx.dispose();
      ctx = await openTestAgent({ model: model() });
      model().script(say('ok'));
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

      expect((model().request(0).body as { thinking: unknown }).thinking).toEqual({ type: 'enabled', keep: 'all' });
    });

    it('sends the env-forced Kimi effort to the provider', async () => {
      await ctx.dispose();
      vi.stubEnv('KIMI_MODEL_THINKING_EFFORT', 'max');
      ctx = await openTestAgent({ model: model() });
      model().script(say('ok'));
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

      expect((model().request(0).body as { thinking: unknown }).thinking).toEqual({ type: 'enabled', effort: 'max', keep: 'all' });
    });

    it('records strict projection resends as separate outbound requests', async () => {
      await ctx.dispose();
      ctx = await openTestAgent({ model: model() });
      model().script(httpError(400, { message: 'tool_use ids must be unique' }), say('strict ok'));
      llmRequester = ctx.get(IAgentLoopService);

      await requestCore(llmRequester);

      expect(model().requests()).toHaveLength(2);
    });

    it('keeps the prompt cache prefix when the model service rejects the message structure and the strict retry resends a well-formed history', async () => {
      model().script(
        say('turn one'),
        httpError(400, { message: 'roles must alternate between user and assistant' }),
        say('turn two'),
        say('turn three'),
      );

      for (const text of ['first', 'second', 'third']) {
        await ctx.rpc.prompt({ input: [{ type: 'text', text }] });
        await ctx.untilTurnEnd();
      }

      const requests = model().requests();
      expect(requests).toHaveLength(4);
      const [, rejected, retried, next] = requests;
      expect(retried!.view).toEqual(rejected!.view);
      expect(next!.view.messages.slice(0, retried!.view.messages.length)).toEqual(retried!.view.messages);
    });

    it('emits cache break with loop-assigned identifiers and per-agent baselines', async () => {
      shouldVerifyResume = false;
      await ctx.dispose();
      const records: TelemetryRecord[] = [];
      const cacheReads = [10000, 5000, 10000, 5000, 1000, 5000, 0, 0, 100, 10000, 1000] as const;
      const usageReply = (index: number) => ({
        ...withUsage({ input: cacheReads[index]! + 100, output: 50, cacheRead: cacheReads[index]!, cacheWrite: 0 }, say(`response-${index + 1}`)),
        headers: { 'x-trace-id': `trace-${index + 1}` },
      });
      model().script(
        ...[0, 1, 2, 5].map(usageReply),
        networkError(),
        withUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, say('zero-usage')),
        ...[8, 9, 10].map(usageReply),
      );
      model().lane('subagent').script(...[3, 4].map(usageReply));
      ctx = await openTestAgent(
        { model: model() },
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

      model().expectCacheBreak('clearing history resets the conversation before the fifth main turn', { at: 'history' });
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
        turn_id: 1,
        step_no: 1,
        request_id: 'trace-5',
        trace_id: 'trace-5',
        prev_turn_id: 0,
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

    beforeEach(async () => {
      ctx = await openTestAgent({ model: model() });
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

      model().script(call('Lookup', { query: 'moon' }, { id: 'call_lookup', rawArguments: '{"query":"moon"}', argumentChunks: 2, invalid: true }));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Look up moon' }] });

      await ctx.untilToolCall({
        content: 'moon-result',
        output: 'moon-result',
      });

      expect(model().request(0).tools).not.toContain('Lookup');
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

      model().script(say('The lookup result is moon-result.'));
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
      ctx = await openTestAgent(
        { model: model() },
        logServices(logger),
      );
      const llmRequester = ctx.get(IAgentLoopService);
      model().script(networkError());

      await expect(
        requestCore(llmRequester, {
          source: {
            type: 'operation',
            requestKind: 'direct_test',
            logFields: { turnStep: '0.1' },
          },
        }),
      ).rejects.toMatchObject({ message: 'fetch failed' });

      expect(entries).toEqual([
        expect.objectContaining({
          requestKind: 'direct_test',
          turnStep: '0.1',
          model: expect.any(String),
          errorName: 'TypeError',
          errorMessage: 'fetch failed',
        }),
      ]);
      expect(JSON.stringify(entries)).not.toContain('messages');
      expect(JSON.stringify(entries)).not.toContain('stack');
    });

    it('fails a retryable provider error on the first attempt — retries are the loop\u2019s concern', async () => {
      ctx = await openTestAgent({ model: model() });
      model().script(networkError());
      const llmRequester = ctx.get(IAgentLoopService);

      await expect(requestCore(llmRequester)).rejects.toMatchObject({
        name: 'APIConnectionError',
      });
      expect(model().requests()).toHaveLength(1);
    });

    it('tracks api_error with the v1 wire shape (model id, alias, protocol, status code)', async () => {
      const records: TelemetryRecord[] = [];
      model().script(httpError(429, { message: 'rate limited' }));
      ctx = await openTestAgent(
        { model: model() },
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
      ctx = await openTestAgent(
        { model: model() },
        telemetryServices(recordingTelemetry(records)),
      );
      const llmRequester = ctx.get(IAgentLoopService);

      model().script(networkError());
      model().lane('compaction').script(networkError());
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
    let logEntries: CapturedLogEntry[];

    beforeEach(async () => {
      const { logger, entries } = captureLogs();
      logEntries = entries;
      ctx = await openTestAgent(
        { model: model() },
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
      model().script(withResponseId('response-1', withUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, say('timed'))));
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
      const events: LlmRunEvent[] = [];
      const { parts, finish } = await collectLLMRequest((onPart) =>
        requestCore(llmRequester, { onEvent: (event) => events.push(event) }, onPart),
      );

      expect(events.find((event) => event.type === 'llm.requested')).toHaveProperty('maxTokens', 384_000);
      expect((model().request(0).body as { max_tokens: number }).max_tokens).toBe(131_072);
      expect(parts).toContainEqual({ type: 'text', text: 'timed' });
      expect(finish).toMatchObject({
        usage: expect.objectContaining({ source: 'estimated', inputOther: expect.any(Number), output: expect.any(Number) }),
        messageId: 'response-1',
        finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      });
      expect(grandTotal(finish.usage)).toBeGreaterThan(0);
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

      expect((model().request(0).body as { max_tokens: number }).max_tokens).toBe(123_000);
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

    beforeEach(async () => {
      ctx = await openTestAgent({ model: model() });
      model().script(say('intent'));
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

      expect((model().request(0).body as { prompt_cache_key: string }).prompt_cache_key).toBe('test-session');
    });
  });

  describe('media recovery across turns', () => {
    function countMedia(messages: readonly ViewMessage[]): number {
      return messages
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'image' || part.type === 'video').length;
    }

    it.each([
      {
        recovery: 'media-degraded',
        response: httpError(413, { message: 'Request Entity Too Large' }),
        keptMedia: 2,
      },
      {
        recovery: 'media-stripped',
        response: httpError(400, { message: 'unsupported image format: image/avif is not supported' }),
        keptMedia: 0,
      },
    ])(
      'starts the next turn as a prefix extension of the $recovery request the previous turn settled on',
      async ({ response, keptMedia }) => {
        const ctx = await openTestAgent({ model: model() });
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
          model().script(response);
          model().script(say('First answer.'));
          await ctx.rpc.prompt({ input: [{ type: 'text', text: 'describe the media' }] });
          await ctx.untilTurnEnd();
          model().script(say('Second answer.'));
          await ctx.rpc.prompt({ input: [{ type: 'text', text: 'and now?' }] });
          await ctx.untilTurnEnd();

          const [rejected, settled, nextTurn] = model().requests();
          expect(countMedia(rejected!.view.messages)).toBeGreaterThan(2);
          expect(countMedia(settled!.view.messages)).toBe(keptMedia);
          expect(nextTurn!.view.system).toBe(settled!.view.system);
          expect(nextTurn!.view.tools).toEqual(settled!.view.tools);
          expect(nextTurn!.view.messages.slice(0, settled!.view.messages.length)).toEqual(settled!.view.messages);
          expect(model().requests()).toHaveLength(3);
          expect(model().promptCache().slice(0, 3)).toMatchObject([
            { rejected: true },
            { rejected: false, break: undefined },
            { rejected: false, baseline: 1, break: undefined },
          ]);

          const mediaMessage = (value: string): Message => ({
            role: 'user',
            content: [{ type: 'image_url', imageUrl: { url: `data:image/png;base64,${value}` } }],
          });
          model().script(httpError(413, { message: 'Request Entity Too Large' }), say('Independent request.'), say('Recovered request.'));
          model().expectCacheBreak('the test sends its own media requests through the requester', { at: 'history' });
          model().expectCacheBreak('media recovery replaces the image the next request sent', { at: 'history' });
          await Promise.all([
            requestCore(ctx.get(IAgentLoopService), { messages: [mediaMessage('AAAA')] }),
            requestCore(ctx.get(IAgentLoopService), { messages: [mediaMessage('BBBB')] }),
          ]);
          const sideCalls = model().requests().slice(3);
          expect(sideCalls.map((request) => countMedia(request.view.messages)).toSorted()).toEqual([0, 1, 1]);
          expect(model().requests()).toHaveLength(6);

          const loop = ctx.get(IAgentLoopService) as IAgentLoopService & {
            resetLoop(): Promise<void>;
          };
          await loop.resetLoop();
          model().expectCacheBreak('resetLoop clears reusable media recovery entries', { at: 'history' });
          model().script(say('After reset.'));
          await ctx.rpc.prompt({ input: [{ type: 'text', text: 'fresh recovery memory' }] });
          await ctx.untilTurnEnd();

          expect(countMedia(model().requests().at(-1)!.view.messages)).toBeGreaterThan(2);
          expect(model().requests()).toHaveLength(7);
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
  readonly onEvent?: (event: LlmRunEvent) => void;
}

async function requestCore(
  loop: IAgentLoopService,
  overrides: RequestOverrides = {},
  onPart: (part: StreamedMessagePart) => void = () => {},
  signal = new AbortController().signal,
) {
  const source: AgentLLMRequestSource = overrides.source ?? { type: 'operation' };
  await loop.ready();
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
        overrides.onEvent?.(event);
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
