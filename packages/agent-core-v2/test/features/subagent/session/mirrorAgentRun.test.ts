import { createControlledPromise } from '@antfu/utils';
import { describe, expect, it, vi } from 'vitest';

import type { IAgentScopeHandle } from '#/_base/di/scope';
import { Event } from '#/_base/event';
import { userCancellationReason } from '#/_base/utils/abort';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { Event2 } from '#/app/event/event2';
import { LifecycleScope } from '#/app/scopes';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { APIProviderRateLimitError } from '#/features/providerCatalog/catalog/errors';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import {
  mirrorAgentRun,
  SubagentCancelled,
  SubagentCompleted,
  SubagentFailed,
  SubagentStarted,
  type MirrorAgentRunOptions,
} from '#/features/subagent/session/mirrorAgentRun';
import {
  ISessionSubagentService,
  type AgentRunCompletion,
  type AgentRunHandle,
  type AgentTaskStartHookContext,
  type AgentTaskStopHookContext,
} from '#/features/subagent/session/subagent';
import { IEventDispatcher } from '#/state/eventDispatcher';

interface MirrorFixture {
  readonly requester: IAgentScopeHandle;
  readonly dispatched: Event2[];
  readonly stopped: AgentTaskStopHookContext[];
  readonly onWillStartAgentTask: ISessionSubagentService['onWillStartAgentTask'];
}

function createMirrorFixture(contextTokens?: number): MirrorFixture {
  const dispatched: Event2[] = [];
  const stopped: AgentTaskStopHookContext[] = [];
  const startListeners = new Set<(context: AgentTaskStartHookContext) => void | Promise<void>>();
  const onWillStartAgentTask: ISessionSubagentService['onWillStartAgentTask'] = (listener) => {
    startListeners.add(listener);
    return { dispose: () => { startListeners.delete(listener); } };
  };
  const child = {
    accessor: {
      get: (id: unknown) => {
        if (id === IAgentScopeContext) return { agentContext: {} };
        if (id === ISessionTokenCountingService) return { statusSize: () => contextTokens };
        return undefined;
      },
    },
  };
  const services = new Map<unknown, unknown>([
    [
      IEventDispatcher,
      {
        dispatch: (event: Event2) => {
          dispatched.push(event);
          return Promise.resolve();
        },
      },
    ],
    [
      ISessionSubagentService,
      {
        onWillStartAgentTask,
        runWillStartAgentTask: async (context: AgentTaskStartHookContext) => {
          await Promise.all([...startListeners].map(async (listener) => listener(context)));
        },
        onDidStopAgentTask: Event.None,
        notifyAgentTaskStopped: (context: AgentTaskStopHookContext) => {
          stopped.push(context);
        },
      },
    ],
    [
      IAgentLifecycleService,
      {
        handleOf: () => (contextTokens === undefined ? undefined : child),
      },
    ],
  ]);
  return {
    requester: {
      id: 'main',
      kind: LifecycleScope.Agent,
      accessor: {
        get: ((id: unknown) => services.get(id)) as IAgentScopeHandle['accessor']['get'],
      },
      dispose: () => {},
    },
    dispatched,
    stopped,
    onWillStartAgentTask,
  };
}

function runHandle(completion: Promise<AgentRunCompletion>): AgentRunHandle {
  return {
    agentId: 'agent-child',
    completion,
    partialOutput: () => '',
  };
}

function terminalEvents(dispatched: readonly Event2[]): Event2[] {
  return dispatched.filter(
    (event) =>
      event.type === SubagentCompleted.type ||
      event.type === SubagentFailed.type ||
      event.type === SubagentCancelled.type,
  );
}

describe('mirrorAgentRun', () => {
  it('emits SubagentStarted and a single SubagentCompleted with context tokens and stop notification', async () => {
    const fixture = createMirrorFixture(321);
    const result: AgentRunCompletion = { summary: 'child result' };
    const mirrored = await mirrorAgentRun(fixture.requester, runHandle(Promise.resolve(result)), {
      profileName: 'coder',
      prompt: 'Investigate',
      signal: new AbortController().signal,
    });

    expect(mirrored).toBe(result);
    expect(fixture.dispatched.map((event) => event.type)).toEqual([
      'subagent.started',
      'subagent.completed',
    ]);
    expect(fixture.dispatched[1]).toMatchObject({
      subagentId: 'agent-child',
      resultSummary: 'child result',
      contextTokens: 321,
    });
    expect(fixture.stopped).toEqual([{ agentName: 'coder', response: 'child result' }]);
  });

  it('respects deferStarted without changing terminal settlement', async () => {
    const fixture = createMirrorFixture();
    await mirrorAgentRun(fixture.requester, runHandle(Promise.resolve({ summary: 'ok' })), {
      profileName: 'coder',
      prompt: 'Investigate',
      signal: new AbortController().signal,
      deferStarted: true,
    });

    expect(fixture.dispatched.map((event) => event.type)).toEqual(['subagent.completed']);
  });

  it('emits SubagentFailed exactly once when the pre-start hook throws and cancel also rejects run.completion', async () => {
    const fixture = createMirrorFixture();
    const controller = new AbortController();
    const blocked = new Error('blocked by PreToolUse hook');
    const completion = new Promise<AgentRunCompletion>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason as Error), { once: true });
    });
    fixture.onWillStartAgentTask(() => {
      throw blocked;
    });
    const options: MirrorAgentRunOptions = {
      profileName: 'coder',
      prompt: 'Investigate',
      signal: controller.signal,
      cancel: (reason) => controller.abort(reason),
    };

    await expect(mirrorAgentRun(fixture.requester, runHandle(completion), options)).rejects.toBe(blocked);
    await Promise.resolve();

    const terminal = terminalEvents(fixture.dispatched);
    expect(terminal).toHaveLength(1);
    expect(terminal[0]).toMatchObject({ type: 'subagent.failed', subagentId: 'agent-child', error: blocked.message });
    expect(fixture.stopped).toEqual([]);
  });

  it('emits SubagentCancelled exactly once when aborted before start and the start hook resolves anyway', async () => {
    const fixture = createMirrorFixture();
    const controller = new AbortController();
    const reason = userCancellationReason();
    const completion = new Promise<AgentRunCompletion>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason as Error), { once: true });
    });
    controller.abort(reason);

    await expect(mirrorAgentRun(fixture.requester, runHandle(completion), {
      profileName: 'coder',
      prompt: 'Investigate',
      signal: controller.signal,
      cancel: (next) => controller.abort(next),
    })).rejects.toBe(reason);
    await Promise.resolve();

    const terminal = terminalEvents(fixture.dispatched);
    expect(terminal).toHaveLength(1);
    expect(terminal[0]).toMatchObject({ type: 'subagent.cancelled', subagentId: 'agent-child' });
  });

  it('emits SubagentCancelled exactly once when aborted during the start hook and the hook resolves anyway', async () => {
    const fixture = createMirrorFixture();
    const controller = new AbortController();
    const gate = createControlledPromise<void>();
    fixture.onWillStartAgentTask(() => gate);
    const reason = userCancellationReason();
    const completion = new Promise<AgentRunCompletion>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason as Error), { once: true });
    });
    const mirrored = mirrorAgentRun(fixture.requester, runHandle(completion), {
      profileName: 'coder',
      prompt: 'Investigate',
      signal: controller.signal,
      cancel: (next) => controller.abort(next),
    });
    await vi.waitFor(() => {
      expect(fixture.dispatched.some((event) => event.type === SubagentStarted.type)).toBe(true);
    });

    controller.abort(reason);
    gate.resolve();
    await expect(mirrored).rejects.toBe(reason);
    await Promise.resolve();

    const terminal = terminalEvents(fixture.dispatched);
    expect(terminal).toHaveLength(1);
    expect(terminal[0]).toMatchObject({ type: 'subagent.cancelled', subagentId: 'agent-child' });
  });

  it('suppresses SubagentFailed for rate-limit failures when suppressRateLimitFailureEvent is enabled', async () => {
    const fixture = createMirrorFixture();
    const rateLimited = new APIProviderRateLimitError('rate limited', 'req-1', null, null, { statusCode: 429 });

    await expect(mirrorAgentRun(fixture.requester, runHandle(Promise.reject(rateLimited)), {
      profileName: 'coder',
      prompt: 'Investigate',
      signal: new AbortController().signal,
      suppressRateLimitFailureEvent: true,
    })).rejects.toBe(rateLimited);

    expect(terminalEvents(fixture.dispatched)).toEqual([]);
  });

  it('routes the single terminal event through options.terminalize instead of the dispatcher', async () => {
    const fixture = createMirrorFixture();
    const terminalized: Array<{ readonly agentId: string; readonly event: Event2 }> = [];
    const failure = new Error('child crashed');

    await expect(mirrorAgentRun(fixture.requester, runHandle(Promise.reject(failure)), {
      profileName: 'coder',
      signal: new AbortController().signal,
      terminalize: (agentId, event) => {
        terminalized.push({ agentId, event });
      },
    })).rejects.toBe(failure);

    expect(terminalEvents(fixture.dispatched)).toEqual([]);
    expect(terminalized).toHaveLength(1);
    expect(terminalized[0]!.agentId).toBe('agent-child');
    expect(terminalized[0]!.event).toMatchObject({ type: 'subagent.failed', error: 'child crashed' });
  });

  it('reports how a run ended even when its session closed first and the services are gone', async () => {
    const fixture = createMirrorFixture();
    let closed = false;
    const requester: IAgentScopeHandle = {
      ...fixture.requester,
      accessor: {
        get: ((id: unknown) => {
          if (closed) throw new Error('InstantiationService has been disposed');
          return fixture.requester.accessor.get(id as never);
        }) as IAgentScopeHandle['accessor']['get'],
      },
    };
    const completion = createControlledPromise<AgentRunCompletion>();
    const mirrored = mirrorAgentRun(requester, runHandle(completion), {
      profileName: 'coder',
      signal: new AbortController().signal,
    });

    closed = true;
    const reason = userCancellationReason();
    completion.reject(reason);

    await expect(mirrored).rejects.toBe(reason);
    expect(terminalEvents(fixture.dispatched).map((event) => event.type)).toEqual([SubagentCancelled.type]);
  });

  it('tracks subagent_finished with usage on failed and cancelled runs from session usage', async () => {
    const records: Array<{ event: string; properties: unknown }> = [];
    const usage = {
      total: { inputOther: 80, inputCacheRead: 20, inputCacheCreation: 5, output: 12 },
    };
    const child = {
      accessor: {
        get: (id: unknown) => {
          if (id === IAgentScopeContext) return { agentContext: {} };
          if (id === IAgentLoopService) {
            return {
              data: () => ({ modelAlias: 'provider/fast' }),
              getEffectiveThinkingLevel: () => 'high',
            };
          }
          if (id === ISessionUsageService) return { status: () => usage };
          return undefined;
        },
      },
    };
    const fixture = createMirrorFixture();
    const services = new Map<unknown, unknown>([
      [
        IAgentLifecycleService,
        {
          handleOf: () => child,
        },
      ],
      [
        ITelemetryService,
        {
          ...noopTelemetryService,
          track2: (event: string, properties: unknown) => records.push({ event, properties }),
        },
      ],
    ]);
    const requester: IAgentScopeHandle = {
      id: 'main',
      kind: LifecycleScope.Agent,
      accessor: {
        get: ((id: unknown) => services.get(id) ?? fixture.requester.accessor.get(id as never)) as IAgentScopeHandle['accessor']['get'],
      },
      dispose: () => {},
    };

    const failure = new Error2(ErrorCodes.PROVIDER_RATE_LIMIT, '429 slow down');
    await expect(
      mirrorAgentRun(requester, runHandle(Promise.reject(failure)), {
        profileName: 'coder',
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(failure);

    const reason = userCancellationReason();
    const controller = new AbortController();
    controller.abort(reason);
    await expect(
      mirrorAgentRun(requester, runHandle(Promise.reject(reason)), {
        profileName: 'coder',
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);

    expect(records).toEqual([
      {
        event: 'subagent_finished',
        properties: {
          subagent_name: 'coder',
          agent_id: 'agent-child',
          parent_agent_id: 'main',
          model: 'provider/fast',
          thinking_effort: 'high',
          outcome: 'failed',
          duration_ms: expect.any(Number),
          error_code: 'provider.rate_limit',
          input_tokens: 105,
          input_cache_read: 20,
          input_cache_creation: 5,
          output_tokens: 12,
        },
      },
      {
        event: 'subagent_finished',
        properties: {
          subagent_name: 'coder',
          agent_id: 'agent-child',
          parent_agent_id: 'main',
          model: 'provider/fast',
          thinking_effort: 'high',
          outcome: 'cancelled',
          duration_ms: expect.any(Number),
          input_tokens: 105,
          input_cache_read: 20,
          input_cache_creation: 5,
          output_tokens: 12,
        },
      },
    ]);
    expect(JSON.stringify(records)).not.toContain('slow down');
  });
});
