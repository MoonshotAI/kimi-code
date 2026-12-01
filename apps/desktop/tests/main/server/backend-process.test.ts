import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  setDesktopTrackImpl: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/app', getVersion: () => '1.2.3' },
}));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: () => true,
}));
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../../src/main/diagnostics/track', () => ({
  setDesktopTrackImpl: mocks.setDesktopTrackImpl,
}));
vi.mock('../../../src/main/server/server-auth', () => ({ desktopServerSecret: () => 'launch-secret' }));

import { startDesktopBackendProcess } from '../../../src/main/server/backend-process';

class FakeChild extends EventEmitter {
  stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  pid: number | undefined = 4242;
  kill = vi.fn((signal: string): boolean => {
    process.nextTick(() => this.emit('exit', null, signal));
    return true;
  });
}

function spawnFakeChild(): FakeChild {
  const child = new FakeChild();
  mocks.spawn.mockReturnValue(child);
  return child;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('startDesktopBackendProcess', () => {
  it('kills the child and waits for its exit when the ready handshake times out', async () => {
    const child = spawnFakeChild();
    vi.useFakeTimers();
    try {
      const pending = startDesktopBackendProcess({}).then(
        () => 'resolved',
        (error: Error) => error.message,
      );
      await vi.advanceTimersByTimeAsync(60_001);
      expect(await pending).toContain('did not report ready');
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects without leaving a child behind when the backend exits before ready', async () => {
    const child = spawnFakeChild();
    const pending = startDesktopBackendProcess({}).then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    process.nextTick(() => child.emit('exit', 1, null));
    expect(await pending).toContain('exited before ready');
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('kills a spawned child when the spawn emits an error', async () => {
    const child = spawnFakeChild();
    const pending = startDesktopBackendProcess({}).then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    process.nextTick(() => child.emit('error', new Error('spawn failed')));
    expect(await pending).toContain('spawn failed');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('leaves no exit timer behind once the child exits on close', async () => {
    const child = spawnFakeChild();
    vi.useFakeTimers();
    try {
      const pending = startDesktopBackendProcess({});
      child.stdout.emit('data', `${JSON.stringify({ type: 'ready', origin: 'http://127.0.0.1:1234', port: 1234 })}\n`);
      const handle = await pending;
      await handle.close();
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
