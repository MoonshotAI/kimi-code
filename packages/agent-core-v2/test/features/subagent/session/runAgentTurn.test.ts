import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createControlledPromise } from '@antfu/utils';
import type { UserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { nodeShellCommand, until } from '@moonshot-ai/testkit/fixtures';
import { bash, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { describe, expect, it, vi, type TestContext } from 'vitest';

import type { IAgentScopeHandle } from '#/_base/di/scope';
import { Emitter } from '#/_base/event';
import { userCancellationReason } from '#/_base/utils/abort';
import { IEventBus, ISessionEventBus, isLoopEvent, type AgentLoopBusEvent, type BusEvent } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { LifecycleScope } from '#/app/scopes';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentTaskService, type AgentTaskInfo } from '#/features/task/agent/task';
import { TaskTerminatedNotice } from '#/features/task/agent/taskOps';
import {
  createMaxStepsExceededError,
  IAgentLoopService,
  type LoopSnapshot,
  type TurnResult,
} from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { Error2, ErrorCodes, isError2 } from '#/errors';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { AUTO_REVIEW_FLAG_ID } from '#/features/autoReview/flag';
import { mirrorAgentRun, SubagentCancelled } from '#/features/subagent/session/mirrorAgentRun';
import { runAgentTurn } from '#/features/subagent/session/runAgentTurn';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import { stubFlag } from '../../../app/flag/stubs';
import { appService, realHostServices, testkitAgentFixtures, type TestAgentContext } from '../../../harness';

interface MockTurn {
  id: number;
  signal: AbortSignal;
  cancel(reason?: unknown): boolean;
  ready: Promise<void>;
  result: Promise<TurnResult>;
}

const turnResults = new WeakMap<MockTurn, TurnResult>();

function makeTurn(result: TurnResult): MockTurn {
  const controller = new AbortController();
  const turn: MockTurn = {
    id: 1,
    signal: controller.signal,
    ready: Promise.resolve(),
    result: Promise.resolve(result),
    cancel: () => {
      controller.abort();
      return true;
    },
  };
  turnResults.set(turn, result);
  return turn;
}

function pendingTurn(
  id: number,
  events?: EventBusStub,
): { readonly turn: MockTurn; finish(result: TurnResult): void } {
  const controller = new AbortController();
  const result = createControlledPromise<TurnResult>();
  const turn: MockTurn = {
    id,
    signal: controller.signal,
    ready: Promise.resolve(),
    result,
    cancel: () => {
      controller.abort();
      return true;
    },
  };
  return {
    turn,
    finish: (value) => {
      turnResults.set(turn, value);
      if (events !== undefined) {
        const outcome = value.type === 'completed'
          ? { type: 'done' as const }
          : value.type === 'failed'
            ? { type: 'failed' as const, error: value.error }
            : value.type === 'blocked'
              ? { type: 'blocked' as const, at: 'turn.starting' as const, cause: { reason: 'blocked' } }
              : { type: 'aborted' as const, reason: value.reason };
        events.emit(turnEnded(id, 'none', outcome));
      }
      result.resolve(value);
    },
  };
}

function assistant(text: string): ContextMessage {
  return { role: 'assistant', content: [{ type: 'text', text }], toolCalls: [] };
}

class EventBusStub {
  private readonly handlers = new Map<string, Set<(event: BusEvent) => void>>();
  private readonly wildcardHandlers = new Set<(event: BusEvent) => void>();
  activeTurnId: number | undefined;
  readonly queue: UserMessage[] = [];

  readonly bus = {
    subscribe: (
      typeOrHandler: string | { readonly type: string } | ((event: BusEvent) => void),
      maybeHandler?: (event: BusEvent) => void,
    ) => {
      if (typeof typeOrHandler === 'function' && !('type' in typeOrHandler)) {
        this.wildcardHandlers.add(typeOrHandler);
        return {
          dispose: () => {
            this.wildcardHandlers.delete(typeOrHandler);
          },
        };
      }
      const type = typeof typeOrHandler === 'string'
        ? typeOrHandler
        : (typeOrHandler as { readonly type: string }).type;
      const handler = maybeHandler!;
      const handlers = this.handlers.get(type) ?? new Set();
      handlers.add(handler);
      this.handlers.set(type, handlers);
      return {
        dispose: () => {
          handlers.delete(handler);
        },
      };
    },
  } as unknown as IEventBus;

  emit(event: BusEvent): void {
    if (isLoopEvent(event)) this.trackLoopEvent(event);
    for (const handler of [...(this.handlers.get(event.type) ?? [])]) handler(event);
    for (const handler of [...this.wildcardHandlers]) handler(event);
  }

  listenerCount(): number {
    let count = this.wildcardHandlers.size;
    for (const handlers of this.handlers.values()) count += handlers.size;
    return count;
  }

  snapshot(): LoopSnapshot {
    return {
      state: this.activeTurnId !== undefined ? 'running' : 'idle',
      activeTurnId: this.activeTurnId,
      queue: this.queue,
      notificationCount: 0,
      paused: false,
      hasPendingRequests: this.activeTurnId !== undefined || this.queue.length > 0,
    };
  }

  private trackLoopEvent(event: LoopEmitted): void {
    if (event.type === 'turn.started') {
      this.activeTurnId = event.turnId;
      this.queue.shift();
      return;
    }
    if (event.type === 'step.started') {
      this.activeTurnId = event.turnId;
      return;
    }
    if (event.type === 'prompt.submitted' || event.type === 'prompt.notified') {
      this.queue.push(event.message);
      return;
    }
    if (event.type === 'prompt.canceled') {
      const index = this.queue.findIndex((entry) => entry.attributes?.promptId === event.promptId);
      if (index >= 0) this.queue.splice(index, 1);
      return;
    }
    if (event.type !== 'turn.ended') return;
    if (event.continuation === 'turn') {
      this.activeTurnId = event.turnId + 1;
      return;
    }
    this.activeTurnId = undefined;
  }
}

function flatLoopEvent<T extends LoopEmitted>(event: T): T & { readonly agentId: string; readonly time: number } {
  return { ...event, agentId: 'agent-child', time: Date.now() };
}

function stepStarted(turnId: number, stepId: string, step = 1): AgentLoopBusEvent<'step.started'> {
  return flatLoopEvent({ type: 'step.started', turnId, step, stepId });
}

function delta(turnId: number, text: string): AgentLoopBusEvent<'llm.delta.part'> {
  return flatLoopEvent({ type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'text', text } });
}

function thinking(turnId: number, think: string, hidden?: boolean): AgentLoopBusEvent<'llm.delta.part'> {
  return flatLoopEvent({ type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'think', think, hidden } });
}

function retrying(
  turnId: number,
  reason: 'backoff' | 'recovery' = 'backoff',
): AgentLoopBusEvent<'llm.retry'> {
  const error = { kind: 'connection', message: 'connection reset', retryable: true } as const;
  const event: Extract<LoopEmitted, { type: 'llm.retry' }> = reason === 'recovery'
    ? { type: 'llm.retry', turnId, step: 1, reason, strategy: 'strict', action: 'retry', error }
    : {
        type: 'llm.retry',
        turnId,
        step: 1,
        reason,
        failedAttempt: 1,
        nextAttempt: 2,
        maxAttempts: 3,
        delayMs: 0,
        error,
      };
  return flatLoopEvent(event);
}

interface TaskFixture {
  readonly info: AgentTaskInfo;
  readonly wait?: Promise<AgentTaskInfo | undefined>;
  readonly stop?: Promise<AgentTaskInfo | undefined>;
}

let lastSubmittedPromptId = 'p';

function promptTurnStarted(turnId: number): AgentLoopBusEvent<'turn.started'> {
  return flatLoopEvent({ type: 'turn.started', turnId, trigger: 'normal', promptIds: [lastSubmittedPromptId] });
}

function turnStarted(turnId: number): AgentLoopBusEvent<'turn.started'> {
  return flatLoopEvent({ type: 'turn.started', promptIds: [], turnId, trigger: 'notify' });
}

function turnEnded(
  turnId: number,
  continuation: 'turn' | 'background' | 'none' = 'none',
  outcome: Extract<LoopEmitted, { type: 'turn.ended' }>['outcome'] = { type: 'done' },
): AgentLoopBusEvent<'turn.ended'> {
  return flatLoopEvent({ type: 'turn.ended', turnId, outcome, continuation });
}

function promptNotified(promptId: string): AgentLoopBusEvent<'prompt.notified'> {
  return flatLoopEvent({
    type: 'prompt.notified',
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'background task completed' }],
      attributes: { promptId, origin: { kind: 'task' } },
    },
  });
}

class TaskServiceStub {
  private readonly fixtures = new Map<string, TaskFixture>();
  private readonly changeEmitter = new Emitter<AgentTaskInfo>();
  private events: EventBusStub | undefined;
  readonly waits: string[] = [];
  readonly stops: Array<{ readonly taskId: string; readonly reason: string | undefined }> = [];
  readonly service = {
    onDidChangeTask: this.changeEmitter.event,
    list: (activeOnly = false) => activeOnly ? [...this.fixtures.values()].map((fixture) => fixture.info) : [],
    wait: (taskId: string) => {
      this.waits.push(taskId);
      const fixture = this.fixtures.get(taskId);
      return fixture?.wait ?? Promise.resolve(fixture?.info);
    },
    stop: async (taskId: string, reason?: string) => {
      this.stops.push({ taskId, reason });
      const fixture = this.fixtures.get(taskId);
      if (fixture?.stop !== undefined) await fixture.stop;
      this.finish(taskId);
      return fixture?.info;
    },
  } as unknown as IAgentTaskService;

  bind(events: EventBusStub): void {
    this.events = events;
  }

  add(taskId: string, fixture: Partial<Omit<TaskFixture, 'info'>> = {}): void {
    this.fixtures.set(taskId, {
      info: { taskId, status: 'running' } as AgentTaskInfo,
      ...fixture,
    });
  }

  finish(taskId: string): void {
    const fixture = this.fixtures.get(taskId);
    if (fixture === undefined) return;
    this.fixtures.delete(taskId);
    const info = { ...fixture.info, status: 'completed' } as AgentTaskInfo;
    this.changeEmitter.fire(info);
    this.events?.emit(new TaskTerminatedNotice({ agentId: 'agent-child', info }));
  }
}

function handleWith(
  turn: MockTurn | Promise<MockTurn>,
  messages: readonly ContextMessage[],
  events = new EventBusStub(),
  retry?: () => Promise<TurnResult>,
  settled?: () => Promise<TurnResult | undefined>,
  taskStub = new TaskServiceStub(),
): {
  readonly handle: IAgentScopeHandle;
  readonly prompts: unknown[];
  readonly cancellations: Array<{ readonly target: unknown; readonly reason: unknown; readonly options: unknown }>;
  readonly suppressions: readonly string[][];
} {
  taskStub.bind(events);
  const prompts: unknown[] = [];
  const cancellations: Array<{ readonly target: unknown; readonly reason: unknown; readonly options: unknown }> = [];
  const suppressions: string[][] = [];
  let launchedTurn: MockTurn | undefined;
  const services = new Map<unknown, unknown>([
    [
      IAgentLoopService,
      {
        ready: async () => {},
        submit: (input: unknown) => {
          prompts.push(input);
          const id = (input as { attributes?: { promptId?: string } } | undefined)?.attributes?.promptId ?? 'p';
          lastSubmittedPromptId = id;
          void Promise.resolve(turn).then((t) => {
            launchedTurn = t;
          });
          return { id, acceptedAs: 'turn' };
        },
        promptSnapshot: (id: string) => {
          if (launchedTurn === undefined) return undefined;
          return { id, state: 'running', result: turnResults.get(launchedTurn) };
        },
        retry,
        settled: settled ?? (async () => (await turn).result),
        snapshot: () => events.snapshot(),
        cancel: (target?: unknown, reason?: unknown, options?: unknown) => {
          cancellations.push({ target, reason, options });
          return true;
        },
        suppressTaskNotifications: (taskIds: readonly string[]) => {
          suppressions.push([...taskIds]);
        },
        get: () => messages,
        messages: () => messages,
      },
    ],
    [IAgentTaskService, taskStub.service],
    [IEventBus, events.bus],
  ]);
  const handle: IAgentScopeHandle = {
    id: 'agent-child',
    kind: LifecycleScope.Agent,
    accessor: {
      get: ((id: unknown) => services.get(id)) as IAgentScopeHandle['accessor']['get'],
    },
    dispose: () => {},
  };
  return { handle, prompts, cancellations, suppressions };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected rejection');
}

describe('runAgentTurn', () => {
  const signal = new AbortController().signal;

  it('returns the final message only after the loop and background tasks are quiescent', async () => {
    const events = new EventBusStub();
    const messages = [assistant('')];
    const continuation = createControlledPromise<TurnResult | undefined>();
    const taskWait = createControlledPromise<AgentTaskInfo | undefined>();
    const tasks = new TaskServiceStub();
    tasks.add('bash-background', { wait: taskWait });
    const { handle, prompts } = handleWith(
      makeTurn({ type: 'completed', steps: 1, truncated: false }),
      messages,
      events,
      undefined,
      () => continuation,
      tasks,
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    let didSettle = false;
    void run.completion.then(
      () => { didSettle = true; },
      () => { didSettle = true; },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(didSettle).toBe(false);

    messages.push(assistant('src/a.ts:12'));
    continuation.resolve({ type: 'completed', steps: 1, truncated: false });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(didSettle).toBe(false);
    expect(tasks.waits).toEqual([]);

    tasks.finish('bash-background');
    taskWait.resolve(undefined);
    await expect(run.completion).resolves.toMatchObject({ summary: 'src/a.ts:12' });
    expect(prompts).toHaveLength(1);

    events.emit(delta(1, ' late text'));
    expect(events.listenerCount()).toBe(0);
  });

  it('carries the loop stop reason alongside the handoff text', async () => {
    const { handle } = handleWith(
      makeTurn({ type: 'completed', steps: 13, truncated: false, stopReason: 'repeat_breaker' }),
      [assistant('Stuck: the same grep keeps returning nothing.')],
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    await expect(run.completion).resolves.toMatchObject({
      summary: 'Stuck: the same grep keeps returning nothing.',
      stopReason: 'repeat_breaker',
    });
  });

  it('fails with agent.no_final_message when the turn ends without text', async () => {
    const { handle } = handleWith(
      makeTurn({ type: 'completed', steps: 13, truncated: false, stopReason: 'repeat_breaker' }),
      [assistant('')],
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    const error = await rejection(run.completion);
    expect(isError2(error) && error.code).toBe(ErrorCodes.AGENT_NO_FINAL_MESSAGE);
    expect((error as Error).message).toContain('stop reason: repeat_breaker');
  });

  it('rewrites the step-cap failure into a model-facing message', async () => {
    const { handle } = handleWith(
      makeTurn({ type: 'failed', steps: 5, error: createMaxStepsExceededError(5) }),
      [assistant('partial work')],
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    const error = await rejection(run.completion);
    expect(isError2(error) && error.code).toBe(ErrorCodes.LOOP_MAX_STEPS_EXCEEDED);
    expect((error as Error).message).toContain('maxSteps=5');
    expect((error as Error).message).not.toContain('config.toml');
  });

  it('still reports max tokens as a failure', async () => {
    const { handle } = handleWith(
      makeTurn({ type: 'completed', steps: 1, truncated: true }),
      [assistant('cut off')],
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    const error = await rejection(run.completion);
    expect(isError2(error) && error.code).toBe(ErrorCodes.AGENT_MAX_TOKENS_EXCEEDED);
  });

  it('does not invent HTTP 429 when rebuilding a stream rate-limit failure', async () => {
    const failure = new Error2(ErrorCodes.PROVIDER_RATE_LIMIT, 'backend stream failure', {
      details: { requestId: 'req-stream' },
    });
    const { handle } = handleWith(makeTurn({ type: 'failed', steps: 1, error: failure }), [
      assistant('partial work'),
    ]);

    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    const error = await rejection(run.completion);

    expect(error).toMatchObject({
      name: 'APIProviderRateLimitError',
      message: 'backend stream failure',
      statusCode: undefined,
      requestId: 'req-stream',
    });
  });

  it('passes through a real HTTP 429 rate-limit error unchanged', async () => {
    const failure = Object.assign(
      new Error2(ErrorCodes.PROVIDER_RATE_LIMIT, 'backend HTTP failure', {
        details: { statusCode: 429, requestId: 'req-http' },
      }),
      { statusCode: 429 },
    );
    const events = new EventBusStub();
    const { handle, prompts } = handleWith(
      makeTurn({ type: 'completed', steps: 1, truncated: false }),
      [assistant('partial work')],
      events,
      async () => ({ type: 'failed', steps: 1, error: failure }),
    );
    let ready = false;
    const run = await runAgentTurn(handle, { kind: 'retry' }, {
      signal,
      onReady: () => {
        ready = true;
      },
    });
    events.emit(stepStarted(1, 'step-retry'));
    events.emit(delta(1, 'partial work'));
    events.emit(turnEnded(1, 'none', { type: 'failed', error: failure }));
    const error = await rejection(run.completion);

    expect(error).toBe(failure);
    expect(error).toMatchObject({ statusCode: 429 });
    expect(prompts).toHaveLength(0);
    expect(ready).toBe(true);
    expect(run.partialOutput()).toBe('partial work');
  });

  it('follows a continuation turn boundary into the follow-up turn before resolving', async () => {
    const events = new EventBusStub();
    const messages = [assistant('prompt-only ack')];
    const first = pendingTurn(1);
    const followUpSettled = createControlledPromise<TurnResult | undefined>();
    const { handle } = handleWith(first.turn, messages, events, undefined, () => followUpSettled);
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    let didSettle = false;
    void run.completion.then(
      () => { didSettle = true; },
      () => { didSettle = true; },
    );

    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(turnEnded(1, 'turn'));
    events.emit(promptNotified('p-follow-up'));
    first.finish({ type: 'completed', steps: 1, truncated: false, stopReason: 'prompt_only' });
    await Promise.resolve();
    await Promise.resolve();
    expect(didSettle).toBe(false);

    events.emit(turnStarted(2));
    events.emit(stepStarted(2, 'step-2-1'));
    await Promise.resolve();
    expect(didSettle).toBe(false);

    messages.push(assistant('follow-up summary'));
    events.emit(turnEnded(2, 'none'));
    followUpSettled.resolve({ type: 'completed', steps: 1, truncated: false });
    await expect(run.completion).resolves.toMatchObject({ summary: 'follow-up summary' });
    expect(didSettle).toBe(true);
    expect(events.listenerCount()).toBe(0);
  });

  it('waits for a background task outliving the final turn and resolves with the task-notification turn summary', async () => {
    const events = new EventBusStub();
    const messages = [assistant('started background work')];
    const first = pendingTurn(1);
    const tasks = new TaskServiceStub();
    tasks.add('bg-task');
    const followUpSettled = createControlledPromise<TurnResult | undefined>();
    const { handle, prompts } = handleWith(first.turn, messages, events, undefined, () => followUpSettled, tasks);
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    let didSettle = false;
    void run.completion.then(
      () => { didSettle = true; },
      () => { didSettle = true; },
    );

    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(turnEnded(1, 'background'));
    first.finish({ type: 'completed', steps: 1, truncated: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(didSettle).toBe(false);

    tasks.finish('bg-task');
    events.emit(promptNotified('task-bg-task'));
    events.emit(turnStarted(2));
    events.emit(stepStarted(2, 'step-2-1'));
    await Promise.resolve();
    expect(didSettle).toBe(false);

    messages.push(assistant('background result incorporated'));
    events.emit(turnEnded(2, 'none'));
    followUpSettled.resolve({ type: 'completed', steps: 1, truncated: false });
    await expect(run.completion).resolves.toMatchObject({ summary: 'background result incorporated' });
    expect(prompts).toHaveLength(1);
    expect(tasks.waits).toEqual([]);
  });

  it('aborts an active model turn and waits for child task termination before rejecting', async () => {
    const events = new EventBusStub();
    const controller = new AbortController();
    const reason = userCancellationReason();
    const first = pendingTurn(1);
    const taskStop = createControlledPromise<AgentTaskInfo | undefined>();
    const tasks = new TaskServiceStub();
    tasks.add('bg-task', { stop: taskStop });
    const { handle, cancellations, suppressions, prompts } = handleWith(
      first.turn,
      [assistant('partial')],
      events,
      undefined,
      undefined,
      tasks,
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal: controller.signal });
    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    let didSettle = false;
    void run.completion.then(
      () => { didSettle = true; },
      () => { didSettle = true; },
    );

    controller.abort(reason);
    events.emit(turnEnded(1, 'background', { type: 'aborted', reason }));
    first.finish({ type: 'cancelled', steps: 1, reason });
    await vi.waitFor(() => {
      expect(tasks.stops).toEqual([{ taskId: 'bg-task', reason: reason.message }]);
    });
    expect(cancellations).toEqual([{ target: undefined, reason, options: { continue: false } }]);
    expect(suppressions).toEqual([['bg-task']]);
    expect(didSettle).toBe(false);

    taskStop.resolve(undefined);
    await expect(rejection(run.completion)).resolves.toBe(reason);
    expect(didSettle).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(events.listenerCount()).toBe(0);
  });

  it('aborts while waiting for background child tasks without starting a stray notification turn', async () => {
    const events = new EventBusStub();
    const controller = new AbortController();
    const reason = userCancellationReason();
    const first = pendingTurn(1);
    const taskStop = createControlledPromise<AgentTaskInfo | undefined>();
    const tasks = new TaskServiceStub();
    tasks.add('bg-task', { stop: taskStop });
    const { handle, suppressions, prompts } = handleWith(
      first.turn,
      [assistant('waiting on background work')],
      events,
      undefined,
      undefined,
      tasks,
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal: controller.signal });
    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(turnEnded(1, 'background'));
    first.finish({ type: 'completed', steps: 1, truncated: false });
    await Promise.resolve();
    await Promise.resolve();

    controller.abort(reason);
    await vi.waitFor(() => {
      expect(suppressions).toEqual([['bg-task']]);
    });
    expect(tasks.stops).toEqual([{ taskId: 'bg-task', reason: reason.message }]);

    taskStop.resolve(undefined);
    await expect(rejection(run.completion)).resolves.toBe(reason);
    expect(prompts).toHaveLength(1);
    expect(events.activeTurnId).toBeUndefined();
  });

  it('does not miss turn or task terminal events that occurred before subscription', async () => {
    const events = new EventBusStub();
    const tasks = new TaskServiceStub();
    tasks.bind(events);
    tasks.add('bg-task');
    events.emit(turnStarted(1));
    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(turnEnded(1, 'background'));
    tasks.finish('bg-task');
    const { handle } = handleWith(
      makeTurn({ type: 'completed', steps: 1, truncated: false }),
      [assistant('already finished')],
      events,
      undefined,
      undefined,
      tasks,
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    await expect(run.completion).resolves.toMatchObject({ summary: 'already finished' });
    expect(events.listenerCount()).toBe(0);
  });

  it('disposes output listeners when prompt submission throws synchronously', async () => {
    const events = new EventBusStub();
    const { handle } = handleWith(
      makeTurn({ type: 'completed', steps: 1, truncated: false }),
      [assistant('done')],
      events,
    );
    handle.accessor.get(IAgentLoopService).submit = (() => {
      throw new Error('Agent loop disposed');
    }) as IAgentLoopService['submit'];

    await expect(runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal })).rejects.toThrow(
      'Agent loop disposed',
    );
    expect(events.listenerCount()).toBe(0);
  });

  it('stops child tasks that appear while the aborted loop is settling', async () => {
    const events = new EventBusStub();
    const controller = new AbortController();
    const reason = 'Timed out';
    const first = pendingTurn(1);
    const tasks = new TaskServiceStub();
    tasks.add('initial-task');
    let spawnOnSettle = false;
    const { handle } = handleWith(
      first.turn,
      [assistant('partial')],
      events,
      undefined,
      async () => {
        if (spawnOnSettle) {
          spawnOnSettle = false;
          tasks.add('late-detached-task');
        }
        return { type: 'cancelled', steps: 1, reason };
      },
      tasks,
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal: controller.signal });
    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));

    spawnOnSettle = true;
    controller.abort(reason);

    await expect(run.completion).rejects.toThrow('Timed out');
    expect(tasks.stops).toEqual([
      { taskId: 'initial-task', reason },
      { taskId: 'late-detached-task', reason },
    ]);
  });

  it('settles when a starting continuation turn is retracted without turn.ended', async () => {
    const events = new EventBusStub();
    const first = pendingTurn(1);
    const { handle } = handleWith(first.turn, [assistant('done')], events);
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, { signal });
    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(promptNotified('p-retracted'));
    events.emit(turnEnded(1, 'turn'));
    first.finish({ type: 'completed', steps: 1, truncated: false });
    await Promise.resolve();
    events.emit(flatLoopEvent({ type: 'prompt.canceled', promptId: 'p-retracted', canceled: true }));
    events.emit(turnEnded(2, 'none', { type: 'aborted' }));
    await expect(run.completion).resolves.toMatchObject({ summary: 'done' });
  });
});

describe('runAgentTurn partial output', () => {
  const signal = new AbortController().signal;
  const cancelled: TurnResult = { type: 'cancelled', steps: 1, reason: userCancellationReason() };

  it('collects only the public text its own turn streamed, without reading the compactable context', async () => {
    const events = new EventBusStub();
    const { turn, finish } = pendingTurn(7, events);
    const launched = createControlledPromise<MockTurn>();
    const runPromise = runAgentTurn(
      handleWith(launched, [], events).handle,
      { kind: 'prompt', prompt: 'find it' },
      { signal },
    );
    events.emit(delta(6, 'text from another turn'));
    launched.resolve(turn);
    const run = await runPromise;

    events.emit(promptTurnStarted(7));
    events.emit(stepStarted(7, 'step-1'));
    events.emit(thinking(7, 'hidden reasoning'));
    events.emit(thinking(7, 'redacted reasoning', true));
    events.emit(delta(7, 'Found the loop '));
    events.emit(delta(7, 'at src/parser.ts:42.'));
    events.emit(stepStarted(7, 'step-2'));
    events.emit(delta(7, 'Drafting the report'));
    events.emit(delta(8, 'text from a later turn'));
    finish(cancelled);
    await rejection(run.completion);

    expect(run.partialOutput()).toBe('Found the loop at src/parser.ts:42.\n\nDrafting the report');
  });

  it('drops the text of a step attempt that is retried', async () => {
    const events = new EventBusStub();
    const { turn, finish } = pendingTurn(1, events);
    const run = await runAgentTurn(
      handleWith(turn, [], events).handle,
      { kind: 'prompt', prompt: 'find it' },
      { signal },
    );

    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(delta(1, 'Checked the parser.'));
    events.emit(stepStarted(1, 'step-2', 2));
    events.emit(delta(1, 'The report starts'));
    events.emit(retrying(1));
    events.emit(stepStarted(1, 'step-3', 3));
    events.emit(delta(1, 'The report, retried'));
    finish({ type: 'failed', steps: 3, error: new Error('provider down') });
    await rejection(run.completion);

    expect(run.partialOutput()).toBe('Checked the parser.\n\nThe report, retried');
  });

  it('discards partial text on backoff retries but keeps it on recovery retries', async () => {
    const events = new EventBusStub();
    const { turn, finish } = pendingTurn(1, events);
    const run = await runAgentTurn(
      handleWith(turn, [], events).handle,
      { kind: 'prompt', prompt: 'find it' },
      { signal },
    );

    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(delta(1, 'Dropped on backoff.'));
    events.emit(retrying(1, 'backoff'));
    expect(run.partialOutput()).toBe('');

    events.emit(delta(1, 'Kept before recovery.'));
    events.emit(retrying(1, 'recovery'));
    expect(run.partialOutput()).toBe('Kept before recovery.');

    events.emit(delta(1, ' Final answer.'));
    finish(cancelled);
    await rejection(run.completion);

    expect(run.partialOutput()).toBe('Kept before recovery. Final answer.');
  });

  it('applies the same retry discard rules to retry-mode loop output', async () => {
    const events = new EventBusStub();
    const failure = new Error('retry exhausted');
    const { handle } = handleWith(
      makeTurn({ type: 'completed', steps: 1, truncated: false }),
      [assistant('done')],
      events,
      async () => ({ type: 'failed', steps: 1, error: failure }),
    );
    const run = await runAgentTurn(handle, { kind: 'retry' }, { signal });

    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(delta(1, 'Dropped.'));
    events.emit(retrying(1, 'backoff'));
    expect(run.partialOutput()).toBe('');

    events.emit(delta(1, 'Kept on recovery.'));
    events.emit(retrying(1, 'recovery'));
    events.emit(turnEnded(1, 'none', { type: 'failed', error: failure }));
    await rejection(run.completion);

    expect(run.partialOutput()).toBe('Kept on recovery.');
  });

  it('does not hand back text from an earlier run of the same agent', async () => {
    const events = new EventBusStub();
    const first = pendingTurn(1, events);
    const firstRun = await runAgentTurn(
      handleWith(first.turn, [assistant('Earlier answer.')], events).handle,
      { kind: 'prompt', prompt: 'find it' },
      { signal },
    );
    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(delta(1, 'Earlier answer.'));
    first.finish({ type: 'completed', steps: 1, truncated: false });
    await expect(firstRun.completion).resolves.toMatchObject({ summary: 'Earlier answer.' });

    const second = pendingTurn(2, events);
    const secondRun = await runAgentTurn(
      handleWith(second.turn, [assistant('Earlier answer.')], events).handle,
      { kind: 'prompt', prompt: 'continue' },
      { signal },
    );
    events.emit(promptTurnStarted(2));
    events.emit(delta(1, 'late text from the earlier turn'));
    second.finish(cancelled);
    await rejection(secondRun.completion);

    expect(firstRun.partialOutput()).toBe('Earlier answer.');
    expect(secondRun.partialOutput()).toBe('');
  });

  it('keeps only the most recent text and never splits a code point', async () => {
    const events = new EventBusStub();
    const { turn, finish } = pendingTurn(1, events);
    const run = await runAgentTurn(
      handleWith(turn, [], events).handle,
      { kind: 'prompt', prompt: 'find it' },
      { signal },
    );

    events.emit(promptTurnStarted(1));
    events.emit(stepStarted(1, 'step-1'));
    events.emit(delta(1, 'oldest finding '));
    for (let index = 0; index < 50; index += 1) {
      events.emit(delta(1, '中文🔁'.repeat(500)));
    }
    events.emit(delta(1, ' newest finding'));
    finish(cancelled);
    await rejection(run.completion);

    const [marker, ...rest] = run.partialOutput().split('\n');
    const kept = rest.join('\n');
    expect(marker).toBe('[earlier text truncated]');
    expect(kept.length).toBeLessThanOrEqual(32 * 1024);
    expect(kept.endsWith(' newest finding')).toBe(true);
    expect(kept).not.toContain('oldest finding');
    expect(kept).not.toMatch(/[\uD800-\uDFFF]/u);
  });

  it('waits for task cleanup and loop unwinding before completing a cancellation', async () => {
    const continuation = createControlledPromise<TurnResult | undefined>();
    const taskStop = createControlledPromise<AgentTaskInfo | undefined>();
    const controller = new AbortController();
    const reason = userCancellationReason();
    const tasks = new TaskServiceStub();
    tasks.add('bash-background', { stop: taskStop });
    const { handle, cancellations, suppressions } = handleWith(
      makeTurn({ type: 'completed', steps: 1, truncated: false }),
      [assistant('')],
      new EventBusStub(),
      undefined,
      () => continuation,
      tasks,
    );
    const run = await runAgentTurn(handle, { kind: 'prompt', prompt: 'find it' }, {
      signal: controller.signal,
    });
    let didSettle = false;
    void run.completion.then(
      () => { didSettle = true; },
      () => { didSettle = true; },
    );

    controller.abort(reason);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(didSettle).toBe(false);
    expect(cancellations).toContainEqual({ target: undefined, reason, options: { continue: false } });
    expect(suppressions).toContainEqual(['bash-background']);
    expect(tasks.stops).toEqual([{ taskId: 'bash-background', reason: reason.message }]);

    tasks.finish('bash-background');
    taskStop.resolve(undefined);
    continuation.resolve({ type: 'cancelled', steps: 1, reason });
    const error = await rejection(run.completion);
    expect(error).toBe(reason);
  });
});

describe('runAgentTurn engine lifecycle', () => {
  async function withEngine(
    context: TestContext,
    body: (env: { readonly agent: TestAgentContext; readonly model: FakeModel; readonly main: IAgentScopeHandle }) => Promise<void>,
  ): Promise<void> {
    const fixtures = testkitAgentFixtures(appService(IFlagService, stubFlag((id) => id !== AUTO_REVIEW_FLAG_ID)), await realHostServices());
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        agent.configure({ tools: ['Bash', 'TaskList', 'TaskOutput', 'TaskStop'] });
        await agent.restorePersisted();
        await agent.rpc.setPermission({ mode: 'yolo' });
        const main = agent.get(IAgentLifecycleService).handleOf('main')!;
        await body({ agent, model, main });
      });
    });
  }

  async function createChild(main: IAgentScopeHandle): Promise<IAgentScopeHandle> {
    const lifecycle = main.accessor.get(IAgentLifecycleService);
    const model = main.accessor.get(IAgentLoopService).getModel();
    const created = await lifecycle.create({ binding: { profile: 'coder', model } });
    const child = lifecycle.handleOf(created.agentId)!;
    child.accessor.get(IAgentPermissionModeService).setMode('yolo');
    child.accessor.get(IAgentLoopService).update({ activeToolNames: ['Bash', 'TaskList', 'TaskOutput', 'TaskStop'] });
    await child.accessor.get(IAgentLoopService).ready();
    return child;
  }

  it('waits for a child background task to notify and resolves with the follow-up turn summary', async (context) => {
    await withEngine(context, async ({ model, main }) => {
      const child = await createChild(main);
      const turnOrigins: string[] = [];
      const subscription = child.accessor.get(IEventBus).subscribe('turn.started', (event) => {
        const origin = event.origin;
        turnOrigins.push(origin?.kind ?? 'unknown');
      });
      try {
        model.lane('subagent').script(
          bash({
            command: nodeShellCommand('setTimeout(() => console.log("bg-done"), 30)'),
            run_in_background: true,
            description: 'short background probe',
          }),
          say('Background probe launched.'),
          say('Background probe finished and folded into summary.'),
        );
        const run = await runAgentTurn(child, { kind: 'prompt', prompt: 'run the background probe' }, {
          signal: new AbortController().signal,
        });
        await expect(run.completion).resolves.toMatchObject({
          summary: 'Background probe finished and folded into summary.',
        });
        expect(turnOrigins).toEqual(['system_trigger', 'task']);
        expect(model.requests('subagent')).toHaveLength(3);
      } finally {
        subscription.dispose();
      }
    });
  });

  it('follows a same-turn background completion handoff into the task-notification turn', async (context) => {
    const dir = await mkdtemp(join(tmpdir(), 'subagent-handoff-'));
    const releasePath = join(dir, 'release');
    try {
      await withEngine(context, async ({ model, main }) => {
        const child = await createChild(main);
        const taskFinished = new Promise<AgentTaskInfo>((resolve) => {
          const sub = child.accessor.get(IEventBus).subscribe(TaskTerminatedNotice, (event) => {
            sub.dispose();
            resolve(event.info);
          });
        });
        const gateScript = [
          `const fs = require('node:fs');`,
          `const timer = setInterval(() => {`,
          `  if (!fs.existsSync(${JSON.stringify(releasePath)})) return;`,
          `  clearInterval(timer);`,
          `  console.log('gated-done');`,
          `}, 10);`,
        ].join('\n');
        model.lane('subagent').script(
          bash({
            command: nodeShellCommand(gateScript),
            run_in_background: true,
            description: 'gated background probe',
          }),
          held('child-step2', say('Initial reply before handoff.'), 1),
          say('Reply after same-turn background handoff.'),
        );
        const run = await runAgentTurn(child, { kind: 'prompt', prompt: 'run a gated background probe' }, {
          signal: new AbortController().signal,
        });
        await model.hold('child-step2').reached();
        await writeFile(releasePath, '1', 'utf8');
        await expect(taskFinished).resolves.toMatchObject({ status: 'completed', exitCode: 0 });
        model.hold('child-step2').release();
        await expect(run.completion).resolves.toMatchObject({
          summary: 'Reply after same-turn background handoff.',
        });
        expect(model.requests('subagent')).toHaveLength(3);
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not start a continuation turn when aborted with a string reason and a pending notification', async (context) => {
    await withEngine(context, async ({ model, main }) => {
      const child = await createChild(main);
      const childLoop = child.accessor.get(IAgentLoopService);
      const controller = new AbortController();
      const startedTurnIds: number[] = [];
      const subscription = child.accessor.get(IEventBus).subscribe('turn.started', (event) => {
        startedTurnIds.push(event.turnId);
      });
      try {
        model.lane('subagent').script(held('child-turn', say('working')));
        const run = await runAgentTurn(child, { kind: 'prompt', prompt: 'do work' }, {
          signal: controller.signal,
        });
        await model.hold('child-turn').reached();
        childLoop.notify({
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'late task note' }],
            attributes: { origin: { kind: 'system_trigger', name: 'stop_hook' } as PromptOrigin },
          },
        });

        controller.abort('Timed out');
        model.hold('child-turn').release();
        await expect(run.completion).rejects.toThrow('Timed out');

        expect(startedTurnIds).toEqual([0]);
        expect(model.requests('subagent')).toHaveLength(1);
        expect(childLoop.snapshot().state).toBe('idle');
      } finally {
        subscription.dispose();
      }
    });
  });

  it('cancels a child waiting on background tasks through mirrorAgentRun with a single SubagentCancelled', async (context) => {
    await withEngine(context, async ({ model, main }) => {
      const child = await createChild(main);
      const controller = new AbortController();
      const terminalTypes: string[] = [];
      const subscription = main.accessor.get(ISessionEventBus).subscribe(SubagentCancelled, (event) => {
        terminalTypes.push(event.type);
      });
      const waitingBackground = new Promise<void>((resolve) => {
        const sub = child.accessor.get(IEventBus).subscribe('turn.ended', (event) => {
          if (event.continuation !== 'background') return;
          sub.dispose();
          resolve();
        });
      });
      try {
        model.lane('subagent').script(
          bash({
            command: nodeShellCommand('setInterval(() => {}, 1000)'),
            run_in_background: true,
            description: 'long background probe',
          }),
          say('Waiting on the background probe.'),
        );
        const run = await main.accessor.get(ISessionSubagentService).run(
          child.accessor.get(IAgentScopeContext).agentContext,
          { kind: 'prompt', prompt: 'start a long background probe' },
          { signal: controller.signal },
        );
        const mirrored = mirrorAgentRun(main, run, {
          profileName: 'coder',
          prompt: 'start a long background probe',
          signal: controller.signal,
          cancel: (reason) => controller.abort(reason),
        });
        void mirrored.catch(() => {});
        await waitingBackground;
        await until('child background task is running', async () => child.accessor.get(IAgentTaskService).list(true).length === 1);

        controller.abort(userCancellationReason());
        await expect(mirrored).rejects.toThrow('Aborted by the user');
        expect(terminalTypes).toEqual(['subagent.cancelled']);
        expect(child.accessor.get(IAgentTaskService).list(true)).toHaveLength(0);
        expect(model.requests('subagent')).toHaveLength(2);
      } finally {
        subscription.dispose();
      }
    });
  });

  it('rejects a reused subagent prompt that is blocked before launch', async (context) => {
    await withEngine(context, async ({ model, main }) => {
      const child = await createChild(main);
      const loop = child.accessor.get(IAgentLoopService);
      model.lane('subagent').script(say('first subagent answer'));
      const first = await runAgentTurn(child, { kind: 'prompt', prompt: 'first question' }, {
        signal: new AbortController().signal,
      });
      await expect(first.completion).resolves.toMatchObject({ summary: 'first subagent answer' });
      expect(model.requests('subagent')).toHaveLength(1);

      const hook = loop.addLoopHook({
        id: 'block-reused-subagent-second-prompt',
        point: 'turn.starting',
        hook: (event) => {
          const hit = event.pending.some(
            (item) =>
              item.kind === 'normal' &&
              item.message.content.some((part) => part.type === 'text' && part.text.includes('second question')),
          );
          return hit ? { type: 'blocked' as const, cause: { by: 'prompt', reason: 'blocked' } } : undefined;
        },
      });
      try {
        const second = await runAgentTurn(child, { kind: 'prompt', prompt: 'second question' }, {
          signal: new AbortController().signal,
        });
        await expect(second.completion).rejects.toThrow('Agent turn could not be started');
        expect(model.requests('subagent')).toHaveLength(1);
      } finally {
        hook.dispose();
      }
    });
  });
});
