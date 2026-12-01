import { describe, expect, it } from 'bun:test';

import type { ILogService } from '#/_base/log/log';
import { AgentInterruptionReminderService } from '#/agent/interruptionReminder/interruptionReminderService';
import {
  INTERRUPTION_REMINDER_VARIANT,
  InterruptionCancellationRequested,
  InterruptionReminderRecorded,
} from '#/agent/interruptionReminder/interruptionReminderOps';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { TurnEnded } from '#/agent/loop/turnOps';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { IAgentStateService } from '#/agent/state/agentState';
import type { Event2 } from '#/app/event/event2';
import type { IEventBus } from '#/app/event/eventBus';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { IEventDispatcher } from '#/state/eventDispatcher';

interface Harness {
  readonly service: AgentInterruptionReminderService;
  readonly dispatched: Event2<any>[];
  readonly notifications: { content: string; variant?: string }[];
  readonly warnings: string[];
  ended(payload: {
    readonly reason: 'completed' | 'cancelled' | 'failed' | 'blocked';
    readonly interruptReason?: 'user_cancelled' | 'aborted';
  }): void;
}

function createHarness(history: readonly ContextMessage[] = []): Harness {
  const dispatched: Event2<any>[] = [];
  const notifications: { content: string; variant?: string }[] = [];
  const warnings: string[] = [];
  let turnEndedHandler: ((event: TurnEnded) => void) | undefined;

  const eventBus = {
    _serviceBrand: undefined,
    publish: () => {},
    subscribe: (_type: unknown, handler: unknown) => {
      turnEndedHandler = handler as (event: TurnEnded) => void;
      return { dispose: () => {} };
    },
  } as unknown as IEventBus;
  const context = { get: () => history } as unknown as { get(): readonly ContextMessage[] };
  const reminder = {
    notify: (content: string, notification?: { variant?: string }) => {
      notifications.push({ content, variant: notification?.variant });
    },
  } as unknown as IAgentReminderService;
  const agentState = {
    contributeState: () => ({ dispose: () => {} }),
  } as unknown as IAgentStateService;
  const dispatcher = {
    _serviceBrand: undefined,
    dispatch: (event: Event2<any>) => {
      dispatched.push(event);
      return Promise.resolve();
    },
  } as unknown as IEventDispatcher;
  const scope = {
    _serviceBrand: undefined,
    agentId: 'main',
    agentContext: {},
  } as unknown as IAgentScopeContext;
  const log = {
    _serviceBrand: undefined,
    level: 'info',
    setLevel: () => {},
    flush: () => Promise.resolve(),
    error: () => {},
    info: () => {},
    debug: () => {},
    child: () => log,
    warn: (message: string) => {
      warnings.push(message);
    },
  } as unknown as ILogService;

  const service = new AgentInterruptionReminderService(
    eventBus,
    context as never,
    reminder,
    agentState,
    dispatcher,
    scope,
    log,
  );

  return {
    service,
    dispatched,
    notifications,
    warnings,
    ended: (payload) => {
      turnEndedHandler?.(
        new TurnEnded({ agentId: 'main', turnId: 3, durationMs: 5, ...payload }),
      );
    },
  };
}

describe('AgentInterruptionReminderService', () => {
  it('records the cancellation and the consumed reminder through the dispatcher', () => {
    const h = createHarness();

    h.ended({ reason: 'cancelled', interruptReason: 'user_cancelled' });

    expect(h.dispatched.map((event) => event.constructor)).toEqual([
      InterruptionCancellationRequested,
      InterruptionReminderRecorded,
    ]);
    expect(h.dispatched[0]).toMatchObject({ agentId: 'main', turnId: 3 });
    expect(h.dispatched[1]).toMatchObject({ agentId: 'main', turnId: 3 });
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]?.variant).toBe(INTERRUPTION_REMINDER_VARIANT);
  });

  it('records nothing for a turn that was not cancelled by the user', () => {
    const h = createHarness();

    h.ended({ reason: 'completed' });
    h.ended({ reason: 'cancelled', interruptReason: 'aborted' });

    expect(h.dispatched).toEqual([]);
    expect(h.notifications).toEqual([]);
  });

  it('records the cancellation through the explicit cancellation entry point', () => {
    const h = createHarness();

    h.service.notifyUserCancellation(7, new Error('cancelled'));

    expect(h.dispatched.map((event) => event.constructor)).toEqual([
      InterruptionCancellationRequested,
      InterruptionReminderRecorded,
    ]);
    expect(h.dispatched[0]).toMatchObject({ agentId: 'main', turnId: 7 });
    expect(h.dispatched[1]).toMatchObject({ agentId: 'main', turnId: 7 });
    expect(h.notifications).toEqual([]);
  });
});
