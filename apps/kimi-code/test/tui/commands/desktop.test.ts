import { describe, expect, it, mock, spyOn, type Mock } from 'bun:test';

import type { KimiRegionProfile } from '@moonshot-ai/kimi-code-oauth';

import { handleDesktopCommand, type DesktopCommandIO } from '#/tui/commands/desktop';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import type { OpenUrlDeps } from '#/utils/open-url';
import * as regionModule from '#/utils/region';

const SESSION_ID = 'session_00000000-0000-4000-8000-000000000086';
const DEEP_LINK = `kimi-code://sessions/${SESSION_ID}`;
const INSTALL_URL = 'https://example.com/code';

spyOn(regionModule, 'currentKimiProfile').mockImplementation(
  () => ({ siteBase: 'https://example.com' }) as unknown as KimiRegionProfile,
);

type Spawn = NonNullable<OpenUrlDeps['spawn']>;
type Stderr = Pick<NodeJS.WriteStream, 'write'>;

function fakeChild(exited: Promise<number> = Promise.resolve(0)): {
  readonly exited: Promise<number>;
} {
  return { exited };
}

function makeIO(
  options: { readonly spawnFails?: boolean; readonly openerNeverExits?: boolean } = {},
): { io: DesktopCommandIO; stderr: Mock<(chunk: string) => boolean>; spawn: Mock<Spawn> } {
  const stderr = mock<(chunk: string) => boolean>(() => true);
  const spawn = mock<Spawn>(() =>
    fakeChild(
      options.openerNeverExits === true ? new Promise<number>(() => {}) : Promise.resolve(0),
    ),
  );
  return {
    io: {
      stderr: { write: stderr as unknown as Stderr['write'] },
      openUrlDeps: {
        platform: 'linux',
        resolveCommandPath: () => (options.spawnFails === true ? undefined : '/usr/bin/xdg-open'),
        spawn,
      },
    },
    stderr,
    spawn,
  };
}

interface HostOptions {
  readonly session?: { id: string };
  readonly waitForSessionAssembly?: () => Promise<void>;
}

function makeHost(options: HostOptions = {}) {
  const state: { session: { id: string } | undefined } = { session: options.session };
  const calls: string[] = [];
  let foregroundTask: ((exitCode: number) => Promise<void>) | undefined;
  const showStatus = mock<(message: string) => void>((message) => {
    calls.push(`status:${message}`);
  });
  const setExitOpenUrl = mock<(url: string) => void>((url) => {
    calls.push(`open-url:${url}`);
  });
  const setExitForegroundTask = mock<(task: (exitCode: number) => Promise<void>) => void>(
    (task) => {
      foregroundTask = task;
      calls.push('foreground-task');
    },
  );
  const stop = mock<(exitCode?: number) => Promise<void>>(() => {
    calls.push('stop');
    return Promise.resolve();
  });
  const waitForSessionAssembly = mock<() => Promise<void>>(
    options.waitForSessionAssembly ?? (async () => {}),
  );
  const host = {
    get session() {
      return state.session;
    },
    showStatus,
    setExitOpenUrl,
    setExitForegroundTask,
    stop,
    waitForSessionAssembly,
  } as unknown as SlashCommandHost;
  return {
    host,
    state,
    calls,
    showStatus,
    setExitOpenUrl,
    setExitForegroundTask,
    stop,
    waitForSessionAssembly,
    foregroundTask: (): ((exitCode: number) => Promise<void>) | undefined => foregroundTask,
  };
}

describe('handleDesktopCommand', () => {
  it('opens the download page and keeps the TUI running when no session is active', async () => {
    const { io, stderr, spawn } = makeIO();
    const host = makeHost();

    await handleDesktopCommand(host.host, '', io);

    expect(host.waitForSessionAssembly).toHaveBeenCalledTimes(1);
    expect(host.showStatus.mock.calls[0]?.[0]).toContain(INSTALL_URL);
    expect(spawn.mock.calls[0]?.[0]).toEqual(['/usr/bin/xdg-open', INSTALL_URL]);
    expect(host.setExitOpenUrl).not.toHaveBeenCalled();
    expect(host.setExitForegroundTask).not.toHaveBeenCalled();
    expect(host.stop).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });

  it('opens the download page with the install argument even when a session is active', async () => {
    const { io, spawn } = makeIO();
    const host = makeHost({ session: { id: SESSION_ID } });

    await handleDesktopCommand(host.host, 'install', io);

    expect(host.waitForSessionAssembly).not.toHaveBeenCalled();
    expect(host.showStatus.mock.calls[0]?.[0]).toContain(INSTALL_URL);
    expect(spawn.mock.calls[0]?.[0]).toEqual(['/usr/bin/xdg-open', INSTALL_URL]);
    expect(host.setExitOpenUrl).not.toHaveBeenCalled();
    expect(host.setExitForegroundTask).not.toHaveBeenCalled();
    expect(host.stop).not.toHaveBeenCalled();
  });

  it('waits for a session that is still being assembled before handing it off', async () => {
    const { io, stderr, spawn } = makeIO();
    let releaseAssembly: () => void = () => {};
    const assembly = new Promise<void>((resolve) => {
      releaseAssembly = resolve;
    });
    const host = makeHost({ waitForSessionAssembly: () => assembly });

    const pending = handleDesktopCommand(host.host, '', io);
    await Promise.resolve();
    expect(host.setExitOpenUrl).not.toHaveBeenCalled();
    expect(host.stop).not.toHaveBeenCalled();

    host.state.session = { id: SESSION_ID };
    releaseAssembly();
    await pending;

    expect(host.calls).toEqual([`open-url:${DEEP_LINK}`, 'foreground-task', 'stop']);
    expect(host.setExitOpenUrl).toHaveBeenCalledWith(DEEP_LINK);
    expect(host.waitForSessionAssembly).toHaveBeenCalledTimes(1);
    expect(host.foregroundTask()).toBeDefined();

    await host.foregroundTask()!(0);
    expect(spawn.mock.calls[0]?.[0]).toEqual(['/usr/bin/xdg-open', DEEP_LINK]);
    expect(stderr).not.toHaveBeenCalled();
  });

  it('hands off the active session after the TUI stops and opens the deep link on exit', async () => {
    const { io, stderr, spawn } = makeIO();
    const host = makeHost({ session: { id: SESSION_ID } });

    await handleDesktopCommand(host.host, '', io);

    expect(host.waitForSessionAssembly).toHaveBeenCalledTimes(1);
    expect(host.calls).toEqual([`open-url:${DEEP_LINK}`, 'foreground-task', 'stop']);
    expect(host.foregroundTask()).toBeDefined();
    expect(DEEP_LINK).toMatch(/^kimi-code:\/\/sessions\/[A-Za-z0-9_-]{1,128}$/);
    expect(spawn).not.toHaveBeenCalled();

    await host.foregroundTask()!(0);

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).toEqual(['/usr/bin/xdg-open', DEEP_LINK]);
    expect(stderr).not.toHaveBeenCalled();
  });

  it('prints the install address when the desktop app cannot be opened', async () => {
    const { io, stderr, spawn } = makeIO({ spawnFails: true });
    const host = makeHost({ session: { id: SESSION_ID } });

    await handleDesktopCommand(host.host, '', io);
    await host.foregroundTask()!(0);

    expect(spawn).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledTimes(1);
    expect(stderr.mock.calls[0]?.[0]).toContain(SESSION_ID);
    expect(stderr.mock.calls[0]?.[0]).toContain(INSTALL_URL);
    expect(stderr.mock.calls[0]?.[0]).toMatch(/\n$/);
  });

  it('still resolves the exit handoff when the opener never reports back', async () => {
    const { io, stderr, spawn } = makeIO({ openerNeverExits: true });
    const host = makeHost({ session: { id: SESSION_ID } });

    await handleDesktopCommand(host.host, '', io);
    const started = Date.now();
    const task = host.foregroundTask()!(0);
    expect(spawn).toHaveBeenCalledTimes(1);
    await task;

    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(stderr).not.toHaveBeenCalled();
  });
});
