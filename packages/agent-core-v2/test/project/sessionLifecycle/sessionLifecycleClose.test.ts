import { describe, expect, it, vi } from 'vitest';

import type { IEnvironmentService } from '#/app/environment/environment';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import { EnvironmentRegistry } from '#/environment/environmentRegistry';
import { InMemorySessionLockService } from '#/persistence/backends/memory/sessionLockService';
import { SessionLifecycleService } from '#/project/sessionLifecycle/sessionLifecycleService';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import { fakeEnvironment } from '../../environment/stubs';

function closeHarness(environments: EnvironmentRegistry): SessionLifecycleService {
  const noopLog = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
  return new SessionLifecycleService(
    undefined as never,
    { workspaceId: 'workspace', persistenceScope: 'workspace' } as never,
    undefined as never,
    undefined as never,
    undefined as never,
    { drain: async () => {} } as never,
    { drainRetirements: async () => {} } as never,
    new InMemorySessionLockService(),
    undefined as never,
    undefined as never,
    noopLog as never,
    undefined as never,
    { publish: () => {} } as never,
    { withContext: () => ({ track2: () => {} }) } as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    environments as unknown as IEnvironmentService,
    undefined as never,
    undefined as never,
    undefined as never,
  );
}

function seedSession(service: SessionLifecycleService, sessionId: string, overrides?: Partial<ISessionScopeHandle>): void {
  const handle = {
    id: sessionId,
    kind: 'session',
    accessor: {
      get: () => ({ list: () => [], setArchived: async () => {} }),
    },
    dispose: () => {},
    ...overrides,
  } as unknown as ISessionScopeHandle;
  (service as unknown as { sessions: Map<string, ISessionScopeHandle> }).sessions.set(sessionId, handle);
}

describe('SessionLifecycleService environment cleanup', () => {
  it.each(['close', 'archive'] as const)('%s drains only the target session environment resources', async (operation) => {
    const registry = new EnvironmentRegistry();
    registry.register(fakeEnvironment('local', 'one'));
    const leaseA = registry.acquire({ environmentId: 'local' });
    const leaseB = registry.acquire({ environmentId: 'local' });
    const killed: string[] = [];
    leaseA.track({ dispose: () => { killed.push('a'); } }, 'session-a');
    leaseB.track({ dispose: () => { killed.push('b'); } }, 'session-b');

    const service = closeHarness(registry);
    seedSession(service, 'session-a');
    await service[operation]('session-a');

    expect(killed).toEqual(['a']);
    leaseA.dispose();
    leaseB.dispose();
  });

  it.each([
    { reason: 'exit', signals: ['SIGTERM'] },
    { reason: 'reclaim', signals: [] },
  ] as const)('closing with reason $reason sends $signals to processes a command left behind', async ({ reason, signals }) => {
    const registry = new EnvironmentRegistry();
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const sent: string[] = [];
    lease.track({
      dispose: () => {},
      forceKillSync: () => {},
      wait: () => Promise.resolve(0),
      signalLeftovers: (signal: NodeJS.Signals | 0) => {
        if (signal !== 0) sent.push(signal);
        return sent.length === 0 || signal !== 0;
      },
    }, 'session-a', { endLeftovers: true });
    await Promise.resolve();

    const service = closeHarness(registry);
    seedSession(service, 'session-a');
    await service.close('session-a', reason);

    expect(sent.slice(0, 1)).toEqual(signals);
    lease.dispose();
    await registry.dispose();
  });

  it('closeForHandoff suppresses external hooks, drains leftovers, disposes concurrently and awaits session dispose without archiving', async () => {
    const registry = new EnvironmentRegistry();
    const drainSpy = vi.spyOn(registry, 'drainSession');
    const setArchived = vi.fn(async () => {});
    const order: string[] = [];
    const resolvers: (() => void)[] = [];

    const agentLifecycle = {
      list: () => [{ agentId: 'main' }, { agentId: 'sub-1' }],
      remove: (agent: { agentId: string }) => {
        order.push(`remove:${agent.agentId}`);
        return new Promise<void>((resolve) => {
          resolvers.push(() => {
            order.push(`removed:${agent.agentId}`);
            resolve();
          });
        });
      },
    };
    const handle = {
      id: 'session-a',
      kind: 'session',
      accessor: {
        get: (key: unknown) => {
          if (key === IAgentLifecycleService) return agentLifecycle;
          return { list: () => [], setArchived };
        },
      },
      dispose: async () => {
        order.push('dispose:session');
      },
    } as unknown as ISessionScopeHandle;

    const service = closeHarness(registry);
    seedSession(service, 'session-a', handle);
    const willClose: { reason: string; suppressExternalHooks?: boolean | undefined }[] = [];
    service.onWillCloseSession((event) => {
      willClose.push({ reason: event.reason, suppressExternalHooks: event.suppressExternalHooks });
    });

    const closing = service.closeForHandoff('session-a');
    await vi.waitFor(() => {
      expect(order.slice(0, 2)).toEqual(['remove:main', 'remove:sub-1']);
    });
    expect(order).not.toContain('dispose:session');
    for (const resolve of resolvers) resolve();
    await closing;

    expect(willClose).toEqual([{ reason: 'exit', suppressExternalHooks: true }]);
    expect(drainSpy).toHaveBeenCalledWith('session-a', { keepLeftovers: false });
    expect(setArchived).not.toHaveBeenCalled();
    expect(service.get('session-a')).toBeUndefined();
    expect(order).toEqual(['remove:main', 'remove:sub-1', 'removed:main', 'removed:sub-1', 'dispose:session']);
    await registry.dispose();
  });

  it('regular close keeps default will-close event shape and does not set suppressExternalHooks', async () => {
    const registry = new EnvironmentRegistry();
    const drainSpy = vi.spyOn(registry, 'drainSession');
    const service = closeHarness(registry);
    seedSession(service, 'session-a');
    const willClose: { reason: string; suppressExternalHooks?: boolean | undefined }[] = [];
    service.onWillCloseSession((event) => {
      willClose.push({ reason: event.reason, suppressExternalHooks: event.suppressExternalHooks });
    });

    await service.close('session-a');

    expect(willClose).toEqual([{ reason: 'exit', suppressExternalHooks: undefined }]);
    expect(drainSpy).toHaveBeenCalledWith('session-a', { keepLeftovers: false });
    await registry.dispose();
  });
});
