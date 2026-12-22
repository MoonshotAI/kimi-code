import { createControlledPromise } from '@antfu/utils';
import { expect, it, vi } from 'vitest';
import { Emitter } from '#/_base/event';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { acquireAgent, AgentAccess } from '#/session/agentLifecycle/agentAccess';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

function setup() {
  const created = new Emitter<AgentContext>();
  const closing = new Emitter<AgentContext>();
  const metadata = createControlledPromise<unknown>();
  let generation = 0;
  let context: AgentContext | undefined;
  const lifecycle = {
    onDidCreate: created.event,
    onWillClose: closing.event,
    get: () => context,
    handleOf: () => context && { id: context.agentId },
    create: async ({ agentId }: { agentId: string }) => {
      if (!context) {
        context = { agentId, generation: ++generation } as AgentContext;
        created.fire(context);
      }
      return context;
    },
  } as unknown as IAgentLifecycleService;
  const session = { accessor: { get: (token: unknown) => {
    if (token === IAgentLifecycleService) return lifecycle;
    if (token === ISessionMetadata) return { read: () => metadata };
    throw new Error(String(token));
  } } } as unknown as ISessionScopeHandle;
  const access = new AgentAccess(lifecycle);
  const release = vi.fn();
  access.onLastRelease(release);
  return { session, access, metadata, release, close: () => {
    closing.fire(context!);
    context = undefined;
  } };
}

it('protects pending reads, shares one generation and retires only after the last reader leaves', async () => {
  const { session, access, metadata, release } = setup();
  const first = acquireAgent(session, 'a', 'read');
  const second = acquireAgent(session, 'a', 'subscribe');
  expect(access.retained).toBe(true);
  metadata.resolve({ agents: { a: {} } });
  const [a, b] = await Promise.all([first, second]);
  expect(a?.generation).toBe(1);
  expect(b?.generation).toBe(1);
  a!.dispose();
  a!.dispose();
  expect(release).not.toHaveBeenCalled();
  b!.allowReclaim();
  expect(access.retained).toBe(false);
  expect(access.held('a')).toBe(true);
  b!.dispose();
  expect(release).toHaveBeenCalledExactlyOnceWith({ agentId: 'a', generation: 1, cold: true });
});

it('does not let an old release unpin a replacement child', async () => {
  const { session, access, metadata, release, close } = setup();
  metadata.resolve({ agents: { a: {} } });
  const old = await acquireAgent(session, 'a', 'read');
  close();
  const current = await acquireAgent(session, 'a', 'read');
  old!.dispose();
  expect(access.held('a')).toBe(true);
  current!.dispose();
  expect(release).toHaveBeenCalledExactlyOnceWith({ agentId: 'a', generation: 2, cold: true });
});

it('releases a missing history reservation', async () => {
  const { session, access, metadata } = setup();
  const result = acquireAgent(session, 'a', 'read');
  metadata.resolve({});
  await expect(result).resolves.toBeUndefined();
  expect(access.held('a')).toBe(false);
  expect(access.retained).toBe(false);
});

it.each(['cancel', 'error'])('releases failed history reservations: %s', async (mode) => {
  const { session, access, metadata } = setup();
  const controller = new AbortController();
  const result = acquireAgent(session, 'a', 'read', controller.signal);
  if (mode === 'error') metadata.reject(new Error('metadata'));
  else {
    controller.abort();
    metadata.resolve({ agents: { a: {} } });
  }
  await expect(result).rejects.toThrow();
  expect(access.held('a')).toBe(false);
  expect(access.retained).toBe(false);
});
