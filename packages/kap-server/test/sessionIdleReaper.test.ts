import { describe, expect, it, jest } from 'bun:test';

import type { ISessionManager, ISessionScopeHandle } from '@moonshot-ai/agent-core-v2';

import type { ServerLogger } from '../src/services/pinoLoggerService';
import { ManagedIdleExit } from '../src/services/managedIdleExit';
import {
  DEFAULT_SESSION_IDLE_RECLAIM_MS,
  SESSION_IDLE_RECLAIM_ENV,
  SessionIdleReaper,
  resolveSessionIdleReclaimMs,
} from '../src/services/sessionIdleReaper';

function fakeSessions(ids: readonly string[]) {
  const calls: string[] = [];
  const fake: {
    calls: string[];
    impl: (sessionId: string) => Promise<boolean>;
    manager: Pick<ISessionManager, 'list' | 'closeIfIdle'>;
  } = {
    calls,
    impl: async (_sessionId: string) => true,
    manager: {
      list: () => ids.map((id) => ({ id }) as unknown as ISessionScopeHandle),
      closeIfIdle: async (sessionId: string) => {
        calls.push(sessionId);
        return fake.impl(sessionId);
      },
    } satisfies Pick<ISessionManager, 'list' | 'closeIfIdle'>,
  };
  return fake;
}

function fakeLogger(): Pick<ServerLogger, 'info' | 'warn'> {
  return { info: jest.fn(), warn: jest.fn() } as unknown as Pick<ServerLogger, 'info' | 'warn'>;
}

describe('SessionIdleReaper', () => {
  it('resolves the idle timeout from the environment', () => {
    expect(resolveSessionIdleReclaimMs({})).toBe(DEFAULT_SESSION_IDLE_RECLAIM_MS);
    expect(resolveSessionIdleReclaimMs({ [SESSION_IDLE_RECLAIM_ENV]: '5000' })).toBe(5000);
    expect(resolveSessionIdleReclaimMs({ [SESSION_IDLE_RECLAIM_ENV]: '0' })).toBe(0);
  });

  it('throws for negative, non-integer, or non-numeric values', () => {
    for (const raw of ['-1', '0.5', 'nope']) {
      expect(() => resolveSessionIdleReclaimMs({ [SESSION_IDLE_RECLAIM_ENV]: raw })).toThrow(
        /KIMI_CODE_SESSION_IDLE_RECLAIM_MS.*non-negative integer/,
      );
    }
  });

  it('stops visiting sessions after close', async () => {
    const sessions = fakeSessions(['s1', 's2']);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    sessions.impl = async () => {
      await gate;
      return true;
    };
    const reaper = new SessionIdleReaper(sessions.manager, fakeLogger(), 1000);
    const first = reaper.sweep();
    const closing = reaper.close();
    release();
    await Promise.all([first, closing]);
    expect(sessions.calls).toEqual(['s1']);
  });

  it('does not re-enter a running sweep, and close waits for it', async () => {
    jest.useFakeTimers();
    try {
      const sessions = fakeSessions(['s1']);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      sessions.impl = async () => {
        await gate;
        return true;
      };
      const reaper = new SessionIdleReaper(sessions.manager, fakeLogger(), 1000);
      const first = reaper.sweep();
      expect(reaper.sweep()).toBe(first);
      reaper.start();
      await jest.advanceTimersByTime(120_000);
      expect(sessions.calls).toEqual(['s1']);
      let closed = false;
      const closing = reaper.close().then(() => {
        closed = true;
      });
      await jest.advanceTimersByTime(120_000);
      expect(sessions.calls).toEqual(['s1']);
      expect(closed).toBe(false);
      release();
      await Promise.all([first, closing]);
      expect(closed).toBe(true);
      await jest.advanceTimersByTime(120_000);
      expect(sessions.calls).toEqual(['s1']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not leave an unhandled rejection when a sweep fails', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);
    const manager = {
      list: () => {
        throw new Error('boom');
      },
      closeIfIdle: async () => true,
    } as unknown as Pick<ISessionManager, 'list' | 'closeIfIdle'>;
    const reaper = new SessionIdleReaper(manager, fakeLogger(), 1000);
    try {
      await expect(reaper.sweep()).rejects.toThrow('boom');
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
      await reaper.close();
    }
  });
});

describe('ManagedIdleExit', () => {
  function setup(
    state: { sessions: number; connections: number },
    closeIfIdle: (id: string) => Promise<boolean> = async () => false,
  ) {
    let now = 0;
    const onIdle = jest.fn();
    const exit = new ManagedIdleExit(
      {
        list: () =>
          Array.from(
            { length: state.sessions },
            (_, index) => ({ id: `s${index}` }) as ISessionScopeHandle,
          ),
        closeIfIdle,
      },
      { size: () => state.connections },
      1000,
      onIdle,
      () => now,
    );
    return { exit, onIdle, advance: (ms: number) => (now += ms) };
  }

  it('fires once after the idle window with no sessions and no connections', async () => {
    const { exit, onIdle, advance } = setup({ sessions: 0, connections: 0 });
    advance(999);
    await exit.sweep();
    expect(onIdle).not.toHaveBeenCalled();
    advance(1);
    await exit.sweep();
    await exit.sweep();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('restarts the idle window while a session or connection is live', async () => {
    const state = { sessions: 1, connections: 0 };
    const { exit, onIdle, advance } = setup(state);
    advance(5000);
    await exit.sweep();
    state.sessions = 0;
    state.connections = 1;
    advance(5000);
    await exit.sweep();
    state.connections = 0;
    advance(999);
    await exit.sweep();
    expect(onIdle).not.toHaveBeenCalled();
    advance(1);
    await exit.sweep();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('unloads idle sessions before measuring the idle window', async () => {
    const state = { sessions: 1, connections: 0 };
    const { exit, onIdle, advance } = setup(state, async () => {
      state.sessions = 0;
      return true;
    });
    await exit.sweep();
    expect(onIdle).not.toHaveBeenCalled();
    advance(1000);
    await exit.sweep();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('keeps the server alive when a session cannot be closed', async () => {
    const state = { sessions: 1, connections: 0 };
    const { exit, onIdle, advance } = setup(state, async () => {
      state.sessions = 0;
      throw new Error('close failed');
    });
    await exit.sweep();
    advance(999);
    await exit.sweep();
    expect(onIdle).not.toHaveBeenCalled();
  });
});
