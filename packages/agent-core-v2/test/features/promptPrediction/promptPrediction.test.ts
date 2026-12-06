import { describe, expect, it, jest, mock } from 'bun:test';

import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { IAgentGoalService } from '#/features/goal/goalService';
import { advanceTimersByTimeAsync } from '#test/helpers/waitFor';

async function waitFor(assert: () => void, timeoutMs = 2000): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    try {
      assert();
      return;
    } catch (error) {
      if (Date.now() - startedAt > timeoutMs) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

import { Emitter } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IFlagService } from '#/app/flag/flag';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentPlanService } from '#/features/plan/plan';
import { SessionPromptPredictionService } from '#/features/promptPrediction/promptPredictionService';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';
import {
  contentsOf,
  createRequester,
  requesterContents,
  type LlmDimension,
  type LlmRequestPart,
  type LlmRequester,
} from '@moonshot-ai/core/llm/requester';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  ISessionActivityView,
  type SessionActivityChangedEvent,
} from '#/session/sessionActivity/sessionActivity';

type PredictionOutcome = Extract<LlmOutcome, { type: 'done' }>;

function finish(
  text: string,
  toolCalls: PredictionOutcome['message']['toolCalls'] = [],
  finishReason: NonNullable<PredictionOutcome['finish']>['finishReason'] = 'completed',
): PredictionOutcome {
  return {
    type: 'done',
    finish: { finishReason, rawFinishReason: finishReason },
    message: {
      role: 'assistant',
      content: text.length === 0 ? [] : [{ type: 'think', think: 'reasoning' }, { type: 'text', text }],
      toolCalls,
    },
    usage: { inputOther: 3, output: 2, inputCacheRead: 5, inputCacheCreation: 1 },
    timing: {
      firstTokenLatencyMs: 120,
      streamDurationMs: 230,
      requestBuildMs: 3,
      serverFirstTokenMs: 117,
      serverDecodeMs: 220,
      clientConsumeMs: 4,
      clientBlockedMs: 200,
    },
    requestId: 'request-1',
  };
}

function structured(message: string | null): string {
  return JSON.stringify({ show: message === null ? 'no' : 'yes', message: message ?? '' });
}

describe('SessionPromptPredictionService', () => {
  it('keeps prediction isolated, strictly once, cancellable, and stale-safe', async () => {
    let enabled = false;
    let lastEnded = { turnId: 0, reason: 'completed' as const };
    let contextSnapshot: readonly ContextMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'hello' }], toolCalls: [] },
    ];
    const originalContext = contextSnapshot;
    let nextResult: () => Promise<PredictionOutcome> = () =>
      Promise.resolve({ ...finish(structured('inspect the failing test')), requestId: undefined });
    const requests: Array<{
      input?: LlmRequestPart;
      maxOutputSize?: number;
      signal?: AbortSignal;
    }> = [];
    const wrap = (current: FullLoopLlmRequester): FullLoopLlmRequester => ({
      [requesterContents]: contentsOf(current),
      with: ((next: LlmRequestPart | LlmRequester<LlmDimension>) =>
        wrap(current.with(contentsOf(next)))) as FullLoopLlmRequester['with'],
      request: (rest) => current.request(rest),
      generate: (rest, control) => {
        const request: (typeof requests)[number] = {
          input: contentsOf(current.with(rest)),
          signal: control.signal,
        };
        requests.push(request);
        control.onEvent?.({ type: 'llm.delta.request_id', requestId: 'request-1' });
        return nextResult();
      },
    });
    const requester = wrap(createRequester() as FullLoopLlmRequester);
    const loop = {
      requester,
      resolveMaxOutputTokens: (maxOutputSize?: number) => {
        requests.push({ maxOutputSize });
        return maxOutputSize;
      },
      history: () => contextSnapshot,
      rawHistory: () => contextSnapshot,
      snapshot: () => ({
        state: 'idle',
        queue: [],
        notificationCount: 0,
        paused: false,
        hasPendingRequests: false,
      }),
    };
    const handle = {
      id: MAIN_AGENT_ID,
      accessor: {
        get: (token: unknown) => {
          if (token === IAgentLoopService) return loop;
          if (token === IAgentStateService) return { get: () => ({ lastEnded }) };
          if (token === IAgentPlanService) return { status: async () => null };
          if (token === IAgentScopeContext) return { agentContext: { agentId: MAIN_AGENT_ID } };
          if (token === ITelemetryService) return telemetry;
          throw new Error('unexpected service');
        },
      },
    };
    const activityEmitter = new Emitter<SessionActivityChangedEvent>();
    const lifecycle = {
      handleOf: (id: string) => id === MAIN_AGENT_ID ? handle : undefined,
      onWillClose: new Emitter<never>().event,
      onDidCreateScope: new Emitter<never>().event,
      onDidClose: new Emitter<never>().event,
    } as unknown as IAgentLifecycleService;
    const activity = {
      state: () => ({
        busy: false,
        mainTurnActive: false,
        pendingInteraction: 'none',
        lastTurnReason: 'completed',
      }),
      onDidChange: activityEmitter.event,
    } as unknown as ISessionActivityView;
    const flags = { enabled: () => enabled } as unknown as IFlagService;
    const log = { info: mock() } as unknown as ILogService;
    const telemetry = { track2: mock() } as unknown as ITelemetryService;
    const service = new SessionPromptPredictionService(lifecycle, activity, flags, log);

    await expect(service.predict({ predictionId: 'disabled', expectedTurnId: 0 })).resolves.toBeNull();
    enabled = true;
    await expect(service.predict({ predictionId: 'first', expectedTurnId: 0 })).resolves.toBe(
      'inspect the failing test',
    );
    await expect(service.predict({ predictionId: 'duplicate', expectedTurnId: 0 })).resolves.toBeNull();
    expect(log.info).toHaveBeenCalledWith('prompt prediction finished', expect.objectContaining({
      status: 'generated',
      input_other: 3,
      cache_read_pct: 55.56,
      ttft_ms: 120,
      stream_duration_ms: 230,
      request_build_ms: 3,
      server_first_token_ms: 117,
      server_decode_ms: 220,
      client_consume_ms: 4,
      client_blocked_ms: 200,
      request_id: 'request-1',
    }));
    expect(telemetry.track2).toHaveBeenCalledWith('prediction_generated', expect.objectContaining({
      status: 'generated',
      input_other: 3,
      output_tokens: 2,
      input_cache_read: 5,
      input_cache_creation: 1,
      request_id: 'request-1',
    }));
    expect(requests).toHaveLength(2);
    const generatedRequests = () => requests.filter((entry) => entry.input !== undefined);
    expect(requests[0]?.maxOutputSize).toBe(512);
    expect(generatedRequests()[0]?.input?.attributes).toEqual({ kind: 'prediction', turnId: 0 });
    expect(generatedRequests()[0]?.input?.model?.maxOutputTokens).toBe(512);
    expect(generatedRequests()[0]?.input?.model?.responseFormat).toEqual({
      type: 'json_schema',
      jsonSchema: {
        name: 'next_prompt_prediction',
        strict: true,
        schema: {
          type: 'object',
          properties: {
            show: { type: 'string', enum: ['yes', 'no'] },
            message: { type: 'string' },
          },
          required: ['show', 'message'],
          additionalProperties: false,
        },
      },
    });
    expect(generatedRequests()[0]?.input?.content?.messages).toHaveLength(2);
    expect(generatedRequests()[0]?.input?.content?.messages?.at(-1)).toEqual({
      role: 'user',
      content: [{
        type: 'text',
        text: expect.stringMatching(
          /predict what THEY would type[\s\S]*NEVER SUGGEST[\s\S]*Format: 2-12 words, match the user's style and language\.[\s\S]*Return JSON matching the provided schema\./,
        ),
      }],
    });
    expect(generatedRequests()[0]?.input?.profile).toBeUndefined();
    expect(contextSnapshot).toBe(originalContext);
    expect(contextSnapshot).toHaveLength(1);

    lastEnded = { turnId: 1, reason: 'completed' };
    nextResult = () => Promise.resolve(finish(structured('ignored'), [{ type: 'function', id: 'call-1', name: 'Read', arguments: '{}' }]));
    await expect(service.predict({ predictionId: 'tools', expectedTurnId: 1 })).resolves.toBeNull();
    expect(contextSnapshot).toBe(originalContext);
    expect(generatedRequests()).toHaveLength(2);

    lastEnded = { turnId: 2, reason: 'completed' };
    nextResult = () => Promise.resolve(finish(structured('run this\u001b[2J')));
    await expect(service.predict({ predictionId: 'control', expectedTurnId: 2 })).resolves.toBeNull();
    expect(generatedRequests()).toHaveLength(3);

    lastEnded = { turnId: 3, reason: 'completed' };
    nextResult = () => Promise.resolve(finish(structured('partial'), [], 'filtered'));
    await expect(service.predict({ predictionId: 'filtered', expectedTurnId: 3 })).resolves.toBeNull();
    expect(generatedRequests()).toHaveLength(4);

    lastEnded = { turnId: 4, reason: 'completed' };
    nextResult = () => new Promise<PredictionOutcome>(() => {});
    const cancelled = service.predict({ predictionId: 'cancel-me', expectedTurnId: 4 });
    await waitFor(() => expect(generatedRequests()).toHaveLength(5));
    expect(service.cancel('other')).toBe(false);
    expect(service.cancel('cancel-me', 'escape')).toBe(true);
    expect(service.cancel('cancel-me', 'escape')).toBe(false);
    await expect(cancelled).resolves.toBeNull();
    expect(generatedRequests()[4]?.signal?.aborted).toBe(true);
    expect(telemetry.track2).toHaveBeenCalledWith('prediction_generated', expect.objectContaining({
      status: 'cancelled',
      reason: 'escape',
    }));
    expect(log.info).toHaveBeenCalledWith('prompt prediction finished', expect.objectContaining({
      status: 'cancelled',
      reason: 'escape',
    }));

    lastEnded = { turnId: 5, reason: 'completed' };
    let resolveStale!: (result: PredictionOutcome) => void;
    nextResult = () => new Promise<PredictionOutcome>((resolve) => {
      resolveStale = resolve;
    });
    const stale = service.predict({ predictionId: 'stale', expectedTurnId: 5 });
    await waitFor(() => expect(generatedRequests()).toHaveLength(6));
    contextSnapshot = [];
    resolveStale(finish(structured('must not leak')));
    await expect(stale).resolves.toBeNull();

    lastEnded = { turnId: 6, reason: 'completed' };
    contextSnapshot = originalContext;
    nextResult = () => new Promise<PredictionOutcome>(() => {});
    const activityCancelled = service.predict({ predictionId: 'activity-cancelled', expectedTurnId: 6 });
    await waitFor(() => expect(generatedRequests()).toHaveLength(7));
    activityEmitter.fire({
      state: {
        busy: true,
        mainTurnActive: false,
        pendingInteraction: 'none',
        lastTurnReason: 'completed',
      },
      cause: 'background',
    });
    await expect(activityCancelled).resolves.toBeNull();
    expect(generatedRequests()[6]?.signal?.aborted).toBe(true);
    expect(telemetry.track2).toHaveBeenCalledWith('prediction_generated', expect.objectContaining({
      status: 'cancelled',
      reason: 'activity_background',
    }));

    lastEnded = { turnId: 7, reason: 'completed' };
    jest.useFakeTimers();
    const timedOut = service.predict({ predictionId: 'timeout', expectedTurnId: 7 });
    try {
      await advanceTimersByTimeAsync((ms) => {
        jest.advanceTimersByTime(ms);
      }, 0);
      expect(generatedRequests()).toHaveLength(8);
      await advanceTimersByTimeAsync((ms) => {
        jest.advanceTimersByTime(ms);
      }, 20_000);
      await expect(timedOut).resolves.toBeNull();
      expect(generatedRequests()[7]?.signal?.aborted).toBe(true);
      expect(telemetry.track2).toHaveBeenCalledWith('prediction_generated', expect.objectContaining({
        status: 'timeout',
      }));
    } finally {
      jest.useRealTimers();
    }

    lastEnded = { turnId: 8, reason: 'completed' };
    nextResult = () => Promise.resolve(finish(structured(null)));
    await expect(service.predict({ predictionId: 'no-prediction', expectedTurnId: 8 })).resolves.toBeNull();
    expect(generatedRequests()).toHaveLength(9);
    expect(telemetry.track2).toHaveBeenCalledWith('prediction_generated', expect.objectContaining({
      status: 'empty',
    }));

    lastEnded = { turnId: 9, reason: 'completed' };
    nextResult = () => Promise.resolve(finish('not json'));
    await expect(service.predict({ predictionId: 'invalid-json', expectedTurnId: 9 })).resolves.toBeNull();
    expect(generatedRequests()).toHaveLength(10);
    expect(telemetry.track2).toHaveBeenCalledWith('prediction_generated', expect.objectContaining({
      status: 'invalid',
    }));

    lastEnded = { turnId: 10, reason: 'completed' };
    nextResult = () => new Promise<PredictionOutcome>(() => {});
    const disposed = service.predict({ predictionId: 'dispose', expectedTurnId: 10 });
    await waitFor(() => expect(generatedRequests()).toHaveLength(11));
    service.dispose();
    await expect(disposed).resolves.toBeNull();
    expect(generatedRequests()[10]?.signal?.aborted).toBe(true);
    expect(telemetry.track2).toHaveBeenCalledWith('prediction_generated', expect.objectContaining({
      status: 'cancelled',
      reason: 'disposed',
    }));
    expect(service.cancel('dispose')).toBe(false);
  });

  it('suppresses prediction when another structured mode or active goal is present', async () => {
    const modeState = {
      activeModes: [] as readonly string[],
      goal: null as { status: string } | null,
    };
    let requestCount = 0;
    const requester = {
      [requesterContents]: contentsOf(createRequester() as FullLoopLlmRequester),
      with: () => requester,
      request: () => {
        requestCount += 1;
        throw new Error('should not request');
      },
      generate: () => {
        requestCount += 1;
        throw new Error('should not generate');
      },
    } as unknown as FullLoopLlmRequester;
    const serviceMap = new Map<unknown, unknown>([
      [
        IAgentLoopService,
        {
          requester,
          resolveMaxOutputTokens: (n?: number) => n,
          rawHistory: () => [
            { role: 'user', content: [{ type: 'text', text: 'hello' }], toolCalls: [] },
          ],
          snapshot: () => ({
            state: 'idle',
            queue: [],
            notificationCount: 0,
            paused: false,
            hasPendingRequests: false,
          }),
        },
      ],
      [
        IAgentStateService,
        { get: () => ({ lastEnded: { turnId: 0, reason: 'completed' } }) },
      ],
      [IAgentPlanService, { status: () => Promise.resolve(null) }],
      [IAgentScopeContext, { agentContext: { agentId: MAIN_AGENT_ID } }],
      [IAgentModeMutexService, { activeModes: () => modeState.activeModes }],
      [
        IAgentGoalService,
        {
          getGoal: () => ({
            goal: modeState.goal,
          }),
        },
      ],
    ]);
    const track2 = mock(() => {});
    serviceMap.set(ITelemetryService, { track2 });
    const handle = {
      id: MAIN_AGENT_ID,
      accessor: {
        get: (token: unknown) => serviceMap.get(token),
      },
    };
    const lifecycle = {
      handleOf: () => handle,
      onWillClose: new Emitter<never>().event,
      onDidCreateScope: new Emitter<never>().event,
      onDidClose: new Emitter<never>().event,
    } as unknown as IAgentLifecycleService;
    const activity = {
      state: () => ({
        busy: false,
        mainTurnActive: false,
        pendingInteraction: 'none',
        lastTurnReason: 'completed',
      }),
      onDidChange: new Emitter<SessionActivityChangedEvent>().event,
    } as unknown as ISessionActivityView;
    const logInfo = mock(() => {});
    const service = new SessionPromptPredictionService(
      lifecycle,
      activity,
      { enabled: () => true } as unknown as IFlagService,
      { info: logInfo } as unknown as ILogService,
    );

    modeState.activeModes = ['spec'];
    const specResult = await service.predict({
      predictionId: 'spec-active',
      expectedTurnId: 0,
    });
    expect(specResult).toBeNull();

    modeState.activeModes = [];
    modeState.goal = { status: 'active' };
    const goalResult = await service.predict({
      predictionId: 'goal-active',
      expectedTurnId: 1,
    });
    expect(goalResult).toBeNull();
    expect(requestCount).toBe(0);
  });
});
