import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { Emitter } from '#/_base/event';
import { TestInstantiationService } from '#/_base/di/test';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IEventBus } from '#/app/event/eventBus';
import { ErrorCodes, Error2 } from '#/errors';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionInitService } from '#/features/sessionInit/sessionInit';
import { SessionInitService } from '#/features/sessionInit/sessionInitService';

describe('SessionInitService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let submit: ReturnType<typeof vi.fn>;
  let modelAlias: string | undefined;
  let handleOf: ReturnType<typeof vi.fn>;
  let addLoopHook: ReturnType<typeof vi.fn>;
  let notifyAgentsMdChanges: ReturnType<typeof vi.fn>;
  let emitCore: (event: Record<string, unknown>) => void;

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    submit = vi.fn(() => ({ id: 'prompt-1', acceptedAs: 'turn' }));
    addLoopHook = vi.fn(() => ({ dispose: () => {} }));
    notifyAgentsMdChanges = vi.fn(async () => {});
    modelAlias = 'mock-model';
    const emitter = new Emitter<CoreLoopEvent>();
    disposables.add(emitter);
    const bus = {
      _serviceBrand: undefined,
      publish: (event: CoreLoopEvent) => emitter.fire(event),
      subscribe: (cls: unknown, handler: (event: CoreLoopEvent) => void) => emitter.event(handler),
    };
    emitCore = (event) =>
      emitter.fire(new CoreLoopEvent({ agentId: 'main', event } as unknown as CoreLoopEvent));
    const loop = { data: () => ({ modelAlias }), submit, addLoopHook };
    const main = {
      id: 'main',
      accessor: {
        get: (id: unknown) => {
          if (id === IAgentLoopService) return loop;
          if (id === IEventBus) return bus;
          if (id === IAgentChangeNotifierService) return { notifyAgentsMdChanges };
          return undefined;
        },
      },
    };
    handleOf = vi.fn((agentId: string) => (agentId === 'main' ? main : undefined));
    ix.stub(IAgentLifecycleService, { _serviceBrand: undefined, handleOf } as unknown as IAgentLifecycleService);
    ix.set(ISessionInitService, new SyncDescriptor(SessionInitService));
  });

  afterEach(() => disposables.dispose());

  it('submits the /init prompt to the main agent as a regular user message', () => {
    ix.get(ISessionInitService).generateAgentsMd();

    expect(submit).toHaveBeenCalledTimes(1);
    const [message] = submit.mock.calls[0] as [
      { role: string; content: { type: string; text: string }[]; attributes: { promptId?: string; origin?: unknown } },
    ];
    expect(message.role).toBe('user');
    expect(message.content).toHaveLength(1);
    expect(message.content[0]?.text).toContain('Task requirements:');
    expect(message.attributes.origin).toBeUndefined();
    expect(message.attributes.promptId).toMatch(/^msg_/);
  });

  it('refreshes AGENTS.md changes before the turn following a finished /init turn', async () => {
    ix.get(ISessionInitService).generateAgentsMd();

    const [message] = submit.mock.calls[0] as [{ attributes: { promptId: string } }];
    const initPromptId = message.attributes.promptId;
    expect(addLoopHook).toHaveBeenCalledTimes(1);
    const { point, hook } = addLoopHook.mock.calls[0]![0] as {
      point: string;
      hook: () => Promise<undefined>;
    };
    expect(point).toBe('turn.starting');

    await hook();
    expect(notifyAgentsMdChanges).not.toHaveBeenCalled();

    emitCore({ type: 'turn.started', turnId: 1, trigger: 'normal', promptId: 'other-prompt', promptIds: ['other-prompt'], origin: { kind: 'user' } });
    emitCore({ type: 'turn.ended', turnId: 1, promptIds: ['other-prompt'], outcome: { type: 'done' } });
    await hook();
    expect(notifyAgentsMdChanges).not.toHaveBeenCalled();

    emitCore({ type: 'turn.started', turnId: 2, trigger: 'normal', promptId: initPromptId, promptIds: [initPromptId], origin: { kind: 'user' } });
    emitCore({ type: 'turn.ended', turnId: 2, promptIds: [initPromptId], outcome: { type: 'done' } });
    await hook();
    await hook();
    expect(notifyAgentsMdChanges).toHaveBeenCalledTimes(1);
  });

  it('forgets a queued /init prompt that is canceled before its turn starts', async () => {
    submit.mockReturnValue({ id: 'prompt-queued', acceptedAs: 'queue' });
    ix.get(ISessionInitService).generateAgentsMd();

    const [message] = submit.mock.calls[0] as [{ attributes: { promptId: string } }];
    const initPromptId = message.attributes.promptId;
    const { hook } = addLoopHook.mock.calls[0]![0] as { hook: () => Promise<undefined> };

    emitCore({ type: 'prompt.canceled', promptId: initPromptId, canceled: true });
    emitCore({ type: 'turn.started', turnId: 1, trigger: 'normal', promptId: 'other-prompt', promptIds: ['other-prompt'], origin: { kind: 'user' } });
    emitCore({ type: 'turn.ended', turnId: 1, promptIds: ['other-prompt'], outcome: { type: 'done' } });
    await hook();
    expect(notifyAgentsMdChanges).not.toHaveBeenCalled();
  });

  it('rejects with SESSION_INIT_FAILED when the main agent has no model bound', () => {
    modelAlias = undefined;

    const error = captureError(() => ix.get(ISessionInitService).generateAgentsMd());

    expect(error).toBeInstanceOf(Error2);
    expect((error as Error2).code).toBe(ErrorCodes.SESSION_INIT_FAILED);
    expect(submit).not.toHaveBeenCalled();
  });

  it('rejects with AGENT_NOT_FOUND when the main agent is missing', () => {
    handleOf.mockReturnValue(undefined);

    const error = captureError(() => ix.get(ISessionInitService).generateAgentsMd());

    expect(error).toBeInstanceOf(Error2);
    expect((error as Error2).code).toBe(ErrorCodes.AGENT_NOT_FOUND);
  });
});

function captureError(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}
