import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Emitter } from '#/_base/event';
import { EnvironmentError, EnvironmentRegistry } from '#/environment/environmentRegistry';
import type { ProcessTree } from '#/os/interface/processTree';
import { fakeEnvironment } from './stubs';

const tree = (pid: number): ProcessTree => ({ pid, parentPid: 4000, startedAtMs: 1_000 });

describe('EnvironmentRegistry', () => {
  let registry: EnvironmentRegistry;
  beforeEach(() => {
    registry = new EnvironmentRegistry();
  });

  afterEach(async () => {
    await registry.dispose();
  });

  it('rejects conflicts', () => {
    registry.register(fakeEnvironment('local', 'one'));
    expect(() => registry.register(fakeEnvironment('local', 'two'))).toThrow(EnvironmentError);
  });

  it('removes the current environment without waiting on held leases', async () => {
    vi.useFakeTimers();
    try {
      const first = fakeEnvironment('local', 'one');
      const second = fakeEnvironment('local', 'two');
      const registration = registry.register(first);
      const lease = registry.acquire({ environmentId: 'local' }, ['fs']);
      const removal = registration.remove();
      await vi.advanceTimersByTimeAsync(5000);
      await removal;
      registry.register(second);
      expect(lease.environment).toBe(first);
      expect(first.disposed).toBe(true);
      expect(registry.acquire({ environmentId: 'local' }).environment).toBe(second);
      lease.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drains a removed environment after its lease is released', async () => {
    const first = fakeEnvironment('local', 'one');
    const originalDispose = first.dispose.bind(first);
    const dispose = vi.fn(originalDispose);
    Object.assign(first, { dispose });
    const registration = registry.register(first);
    const lease = registry.acquire({ environmentId: 'local' });
    const removal = registration.remove();
    expect(dispose).not.toHaveBeenCalled();
    lease.dispose();
    await removal;
    expect(dispose).toHaveBeenCalledTimes(1);
    await registration.remove();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('disposes a removed environment after the drain timeout', async () => {
    vi.useFakeTimers();
    try {
      const first = fakeEnvironment('local', 'one');
      const registration = registry.register(first);
      const lease = registry.acquire({ environmentId: 'local' });
      const removal = registration.remove();

      await vi.advanceTimersByTimeAsync(5000);
      await removal;

      expect(first.disposed).toBe(true);
      lease.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fallback when a environment is missing', () => {
    registry.register(fakeEnvironment('local', 'one'));
    expect(() => registry.acquire({ environmentId: 'ssh1' })).toThrow('ssh1');
  });

  it('untracks caller-disposed resources so drain disposes each resource exactly once, survivors in reverse order', async () => {
    const registration = registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const order: string[] = [];
    const counts = new Map<string, number>();
    const resource = (name: string) => ({
      dispose: () => {
        counts.set(name, (counts.get(name) ?? 0) + 1);
        order.push(name);
      },
    });
    const a = lease.track(resource('a'));
    const b = lease.track(resource('b'));
    const c = lease.track(resource('c'));
    b.dispose();
    b.dispose();
    vi.useFakeTimers();
    try {
      const removal = registration.remove();
      await vi.advanceTimersByTimeAsync(5000);
      await removal;
    } finally {
      vi.useRealTimers();
    }
    lease.dispose();
    expect(order).toEqual(['b', 'c', 'a']);
    expect(counts.get('a')).toBe(1);
    expect(counts.get('b')).toBe(1);
    expect(counts.get('c')).toBe(1);
  });

  it('rejects track once the environment has been removed', async () => {
    vi.useFakeTimers();
    try {
      const registration = registry.register(fakeEnvironment('local', 'one'));
      const lease = registry.acquire({ environmentId: 'local' });
      const removal = registration.remove();
      await vi.advanceTimersByTimeAsync(5000);
      await removal;
      expect(() => lease.track({ dispose: () => {} })).toThrow('unavailable');
      lease.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drains only the closing session resources and keeps other sessions and untagged resources alive', async () => {
    const registration = registry.register(fakeEnvironment('local', 'one'));
    const leaseA = registry.acquire({ environmentId: 'local' });
    const leaseB = registry.acquire({ environmentId: 'local' });
    const order: string[] = [];
    const counts = new Map<string, number>();
    const resource = (name: string) => ({
      dispose: () => {
        counts.set(name, (counts.get(name) ?? 0) + 1);
        order.push(name);
      },
    });
    leaseA.track(resource('terminal-a'), 'session-a');
    leaseA.track(resource('background-a'), 'session-a');
    leaseB.track(resource('terminal-b'), 'session-b');
    leaseA.track(resource('shared-mcp'));

    await registry.drainSession('session-a');
    expect(order).toEqual(['background-a', 'terminal-a']);

    leaseA.dispose();
    leaseB.dispose();
    await registration.remove();
    expect(order).toEqual(['background-a', 'terminal-a', 'shared-mcp', 'terminal-b']);
    for (const name of ['terminal-a', 'background-a', 'terminal-b', 'shared-mcp']) {
      expect(counts.get(name)).toBe(1);
    }
  });

  it('drains a session resources across every environment in the workspace', async () => {
    registry.register(fakeEnvironment('local', 'one'));
    registry.register(fakeEnvironment('ssh1', 'one'));
    const localLease = registry.acquire({ environmentId: 'local' });
    const sshLease = registry.acquire({ environmentId: 'ssh1' });
    const order: string[] = [];
    localLease.track({ dispose: () => { order.push('local-a'); } }, 'session-a');
    sshLease.track({ dispose: () => { order.push('ssh-a'); } }, 'session-a');
    sshLease.track({ dispose: () => { order.push('ssh-b'); } }, 'session-b');

    await registry.drainSession('session-a');
    expect(order).toEqual(['ssh-a', 'local-a']);

    localLease.dispose();
    sshLease.dispose();
  });

  it('drainSession continues past a failing resource', async () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const order: string[] = [];
    lease.track({ dispose: () => { order.push('first'); } }, 'session-a');
    lease.track({
      dispose: () => {
        order.push('boom');
        throw new Error('kill failed');
      },
    }, 'session-a');
    lease.track({ dispose: () => { order.push('survivor'); } }, 'session-b');

    await registry.drainSession('session-a');
    expect(order).toEqual(['boom', 'first']);
    lease.dispose();
  });

  it('awaits an in-flight readiness signal instead of erroring, then acquires once ready', async () => {
    const current = fakeEnvironment('local', 'one', { status: 'disconnected' });
    registry.register(current);
    let releaseReady!: () => void;
    current.whenReady = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    current.setStatus('connecting');

    let settled = false;
    const pending = registry.acquireWhenReady({ environmentId: 'local' }, ['fs']).then((lease) => {
      settled = true;
      return lease;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(() => registry.acquire({ environmentId: 'local' })).toThrow('connecting');

    current.setStatus('ready');
    current.whenReady = undefined;
    releaseReady();
    const lease = await pending;
    expect(settled).toBe(true);
    expect(lease.environment).toBe(current);
    lease.dispose();
  });

  it('force-kills every tracked process that has not been disposed, across environments', () => {
    registry.register(fakeEnvironment('local', 'one'));
    registry.register(fakeEnvironment('ssh1', 'one'));
    const local = registry.acquire({ environmentId: 'local' });
    const remote = registry.acquire({ environmentId: 'ssh1' });
    const trackedProcess = (name: string, killed: string[]) => ({
      dispose: () => {},
      forceKillSync: () => {
        killed.push(name);
      },
    });
    const killed: string[] = [];
    const a = local.track(trackedProcess('a', killed), 'session-1');
    local.track(trackedProcess('b', killed));
    remote.track(trackedProcess('c', killed), 'session-2');
    local.track({ dispose: () => {} });
    a.dispose();

    registry.killTrackedProcessesSync();

    expect(killed).toEqual(['b', 'c']);
    local.dispose();
    remote.dispose();
  });

  it('leaves a process that asks to be kept running when the host exits', () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const forceKillSync = vi.fn();
    let kept = true;
    lease.track({ dispose: () => {}, forceKillSync }, 'session-1', { keepOnExit: () => kept });

    registry.killTrackedProcessesSync();
    expect(forceKillSync).not.toHaveBeenCalled();

    kept = false;
    registry.killTrackedProcessesSync();
    expect(forceKillSync).toHaveBeenCalledOnce();
    lease.dispose();
  });

  it('keeps force-killing tracked processes while a dispose is still waiting on their owners', async () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const killed: string[] = [];
    lease.track({
      dispose: () => {},
      forceKillSync: () => {
        killed.push('process');
      },
    });
    let releaseOwner = (): void => {};
    lease.track({
      dispose: () => new Promise<void>((resolve) => {
        releaseOwner = resolve;
      }),
    });

    const disposal = registry.dispose();
    await Promise.resolve();
    registry.killTrackedProcessesSync();
    expect(killed).toEqual(['process']);

    releaseOwner();
    await disposal;
    registry.killTrackedProcessesSync();
    expect(killed).toEqual(['process']);
    lease.dispose();
  });

  it('lists the processes it would force-kill and announces every change', async () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const snapshots: (readonly number[])[] = [];
    registry.onDidChangeTrackedProcesses(() => snapshots.push(registry.trackedProcesses().map(({ pid }) => pid)));
    let exitBash = (_code: number): void => {};
    const bashExited = new Promise<number>((resolve) => {
      exitBash = resolve;
    });
    const bash = lease.track({ processTree: tree(4101), dispose: () => {}, forceKillSync: () => {}, wait: () => bashExited }, 'session-1');
    const mcp = lease.track({ processTree: tree(4102), dispose: () => {}, forceKillSync: () => {} }, 'session-1');
    lease.track({ processTree: tree(4103), dispose: () => {} });

    bash.dispose();
    exitBash(0);
    await bashExited;
    await Promise.resolve();
    mcp.dispose();

    expect(snapshots).toEqual([[4101], [4101, 4102], [4102], []]);
    lease.dispose();
  });

  it('leaves out a process that may outlive the host, and announces when that changes', () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const changed = new Emitter<void>();
    let kept = false;
    const bash = lease.track({ processTree: tree(4101), dispose: () => {}, forceKillSync: () => {} }, 'session-1', {
      keepOnExit: () => kept,
      onDidChangeKeepOnExit: changed.event,
    });
    const snapshots: (readonly number[])[] = [];
    registry.onDidChangeTrackedProcesses(() => snapshots.push(registry.trackedProcesses().map(({ pid }) => pid)));

    kept = true;
    changed.fire();
    kept = false;
    changed.fire();
    bash.dispose();
    changed.fire();

    expect(snapshots).toEqual([[], [4101], []]);
    lease.dispose();
  });

  it('lists what a process left behind until nothing of it runs', async () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const exited = Promise.resolve(0);
    let alive = true;
    lease.track(
      {
        processTree: tree(4101),
        dispose: () => {},
        forceKillSync: () => {},
        wait: () => exited,
        signalLeftovers: (signal: NodeJS.Signals | 0) => {
          if (!alive) return false;
          if (signal !== 0) alive = false;
          return true;
        },
      },
      'session-1',
      { endLeftovers: true },
    );

    await exited;
    await Promise.resolve();

    expect(registry.trackedProcesses()).toEqual([{ ...tree(4101), leaderExited: true }]);
    lease.dispose();
  });

  it('keeps force-killing a disposed process until it has exited', async () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const forceKillSync = vi.fn();
    let exit = (_code: number): void => {};
    const exited = new Promise<number>((resolve) => {
      exit = resolve;
    });
    const tracked = lease.track({ dispose: () => {}, forceKillSync, wait: () => exited });

    tracked.dispose();
    registry.killTrackedProcessesSync();
    expect(forceKillSync).toHaveBeenCalledOnce();

    exit(0);
    await exited;
    await Promise.resolve();
    registry.killTrackedProcessesSync();
    expect(forceKillSync).toHaveBeenCalledOnce();
    lease.dispose();
  });

  it('stops force-killing a process whose wait fails', async () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const forceKillSync = vi.fn();
    const failed = Promise.reject(new Error('spawn error'));
    lease.track({ dispose: () => {}, forceKillSync, wait: () => failed });

    await failed.catch(() => {});
    await Promise.resolve();
    registry.killTrackedProcessesSync();
    expect(forceKillSync).not.toHaveBeenCalled();
    lease.dispose();
  });

  it('force-kills tracked processes when the host process exits, and stops listening once they have exited', async () => {
    const exitListeners = process.listenerCount('exit');
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    let exitFirst = (_code: number): void => {};
    const firstExited = new Promise<number>((resolve) => {
      exitFirst = resolve;
    });
    let exitSecond = (_code: number): void => {};
    const secondExited = new Promise<number>((resolve) => {
      exitSecond = resolve;
    });
    const first = vi.fn();
    const second = vi.fn();
    lease.track({ dispose: () => {}, forceKillSync: first, wait: () => firstExited });
    lease.track({ dispose: () => {}, forceKillSync: second, wait: () => secondExited });
    lease.track({ dispose: () => {} });

    expect(process.listenerCount('exit')).toBe(exitListeners + 1);
    const onExit = process.listeners('exit').at(-1)!;
    onExit(0);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();

    exitFirst(0);
    await firstExited;
    await Promise.resolve();
    expect(process.listenerCount('exit')).toBe(exitListeners + 1);

    exitSecond(0);
    await secondExited;
    await Promise.resolve();
    expect(process.listenerCount('exit')).toBe(exitListeners);
    lease.dispose();
  });

  it('stops listening for the host process exit once its tracked processes are disposed without a wait', () => {
    const exitListeners = process.listenerCount('exit');
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const tracked = lease.track({ dispose: () => {}, forceKillSync: () => {} });
    expect(process.listenerCount('exit')).toBe(exitListeners + 1);

    tracked.dispose();

    expect(process.listenerCount('exit')).toBe(exitListeners);
    lease.dispose();
  });

  describe('processes left behind by a tracked one', () => {
    async function leaveBehind(sessionId: string, options: { readonly endLeftovers?: boolean; readonly ignoresTerm?: boolean } = {}) {
      let alive = true;
      const signals: string[] = [];
      const lease = registry.acquire({ environmentId: 'local' });
      const tracked = lease.track({
        dispose: () => {},
        forceKillSync: () => {},
        wait: () => Promise.resolve(0),
        signalLeftovers: (signal: NodeJS.Signals | 0) => {
          if (!alive) return false;
          if (signal !== 0) signals.push(signal);
          if (signal === 'SIGKILL' || (signal === 'SIGTERM' && options.ignoresTerm !== true)) alive = false;
          return true;
        },
      }, sessionId, { endLeftovers: options.endLeftovers ?? true });
      await Promise.resolve();
      tracked.dispose();
      lease.dispose();
      return { signals, exit: () => { alive = false; } };
    }

    beforeEach(() => {
      registry.register(fakeEnvironment('local', 'one'));
    });

    it('ends them with their own session', async () => {
      const mine = await leaveBehind('session-a');
      const other = await leaveBehind('session-b');
      const untracked = await leaveBehind('session-a', { endLeftovers: false });

      await registry.drainSession('session-a');

      expect(mine.signals).toEqual(['SIGTERM']);
      expect(other.signals).toEqual([]);
      expect(untracked.signals).toEqual([]);
    });

    it('keeps them on request and still ends them with a later drain', async () => {
      const left = await leaveBehind('session-a');
      await registry.drainSession('session-a', { keepLeftovers: true });
      expect(left.signals).toEqual([]);

      await registry.drainSession('session-a');
      expect(left.signals).toEqual(['SIGTERM']);
    });

    it('force-kills the ones that ignore the request to stop', async () => {
      vi.useFakeTimers();
      try {
        const left = await leaveBehind('session-a', { ignoresTerm: true });
        const drained = registry.drainSession('session-a');
        await vi.advanceTimersByTimeAsync(4000);
        expect(left.signals).toEqual(['SIGTERM']);
        await vi.advanceTimersByTimeAsync(1100);
        await drained;
        expect(left.signals).toEqual(['SIGTERM', 'SIGKILL']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends them when the registry is disposed', async () => {
      const left = await leaveBehind('session-a');
      await registry.dispose();
      expect(left.signals).toEqual(['SIGTERM']);
    });

    it('force-kills them when the host process exits', async () => {
      const left = await leaveBehind('session-a');
      process.listeners('exit').at(-1)!(0);
      expect(left.signals).toEqual(['SIGKILL']);
    });

    it('lets go of them once they have all exited', async () => {
      vi.useFakeTimers();
      try {
        const exitListeners = process.listenerCount('exit');
        const left = await leaveBehind('session-a');
        expect(process.listenerCount('exit')).toBe(exitListeners + 1);

        left.exit();
        await vi.advanceTimersByTimeAsync(1000);

        expect(process.listenerCount('exit')).toBe(exitListeners);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('keeps sweeping the remaining processes when one force kill throws', () => {
    registry.register(fakeEnvironment('local', 'one'));
    const lease = registry.acquire({ environmentId: 'local' });
    const survivor = vi.fn();
    lease.track({ dispose: () => {}, forceKillSync: () => { throw new Error('kill failed'); } });
    lease.track({ dispose: () => {}, forceKillSync: survivor });

    expect(() => registry.killTrackedProcessesSync()).not.toThrow();
    expect(survivor).toHaveBeenCalledOnce();
    lease.dispose();
  });
});
