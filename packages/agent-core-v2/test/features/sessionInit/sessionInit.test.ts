import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { IAgentLoopService } from '#/agent/loop/loop';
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

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    submit = vi.fn(async () => ({ id: 'prompt-1', acceptedAs: 'turn' as const }));
    modelAlias = 'mock-model';
    const loop = { data: () => ({ modelAlias }), submit };
    const main = {
      id: 'main',
      accessor: {
        get: (id: unknown) => (id === IAgentLoopService ? loop : undefined),
      },
    };
    handleOf = vi.fn((agentId: string) => (agentId === 'main' ? main : undefined));
    ix.stub(IAgentLifecycleService, { _serviceBrand: undefined, handleOf } as unknown as IAgentLifecycleService);
    ix.set(ISessionInitService, new SyncDescriptor(SessionInitService));
  });

  afterEach(() => disposables.dispose());

  it('submits the /init prompt to the main agent as a regular user message', async () => {
    await ix.get(ISessionInitService).generateAgentsMd();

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

  it('rejects with SESSION_INIT_FAILED when the main agent has no model bound', () => {
    modelAlias = undefined;

    const error = captureError(() => { void ix.get(ISessionInitService).generateAgentsMd(); });

    expect(error).toBeInstanceOf(Error2);
    expect((error as Error2).code).toBe(ErrorCodes.SESSION_INIT_FAILED);
    expect(submit).not.toHaveBeenCalled();
  });

  it('rejects with AGENT_NOT_FOUND when the main agent is missing', () => {
    handleOf.mockReturnValue(undefined);

    const error = captureError(() => { void ix.get(ISessionInitService).generateAgentsMd(); });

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
