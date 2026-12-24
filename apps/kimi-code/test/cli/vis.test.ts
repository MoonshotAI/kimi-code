import { EventEmitter } from 'node:events';

import { Command } from 'commander';
import { afterEach, describe, it, expect, vi } from 'vitest';

import { handleVis, registerVisCommand, type VisDeps } from '#/cli/sub/vis';

function makeDeps(over: Partial<VisDeps> = {}): {
  deps: VisDeps;
  opened: string[];
  out: string[];
} {
  const opened: string[] = [];
  const out: string[] = [];
  const deps: VisDeps = {
    getHomeDir: () => '/home/k',
    startVisServer: vi.fn(async (o) => ({
      port: 41234,
      host: '127.0.0.1',
      url: 'http://127.0.0.1:41234/',
      close: async () => {},
      _opts: o,
    })) as unknown as VisDeps['startVisServer'],
    openUrl: async (u: string) => {
      opened.push(u);
    },
    waitForShutdown: async () => {},
    stdout: {
      write: (s: string) => {
        out.push(s);
        return true;
      },
    },
    stderr: { write: () => true },
    exit: vi.fn() as unknown as VisDeps['exit'],
    ...over,
  };
  return { deps, opened, out };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('handleVis', () => {
  it('starts the server with the home dir + auto port and opens the browser', async () => {
    const { deps, opened, out } = makeDeps();
    await handleVis(deps, { open: true });
    expect(deps.startVisServer).toHaveBeenCalledWith(
      expect.objectContaining({ homeDir: '/home/k', port: 0 }),
    );
    expect(opened).toEqual(['http://127.0.0.1:41234/']);
    expect(out.join('')).toContain('http://127.0.0.1:41234/');
  });

  it('does not open the browser when open is false', async () => {
    const { deps, opened } = makeDeps();
    await handleVis(deps, { open: false });
    expect(opened).toEqual([]);
  });

  it('deep-links to a session when sessionId is given', async () => {
    const { deps, opened } = makeDeps();
    await handleVis(deps, { open: true, sessionId: 'sess_abc' });
    expect(opened[0]).toBe('http://127.0.0.1:41234/sessions/sess_abc');
  });

  it('uses the explicit port when provided', async () => {
    const { deps } = makeDeps();
    await handleVis(deps, { open: false, port: 4321 });
    expect(deps.startVisServer).toHaveBeenCalledWith(
      expect.objectContaining({ homeDir: '/home/k', port: 4321 }),
    );
  });

  it('closes the server after shutdown', async () => {
    const close = vi.fn(async () => {});
    const { deps } = makeDeps({
      startVisServer: vi.fn(async () => ({
        port: 41234,
        host: '127.0.0.1',
        url: 'http://127.0.0.1:41234/',
        close,
      })) as unknown as VisDeps['startVisServer'],
    });
    await handleVis(deps, { open: false });
    expect(close).toHaveBeenCalledOnce();
  });

  it('reports a clean error and exits when the server fails to start', async () => {
    const errored: string[] = [];
    const { deps, opened } = makeDeps({
      startVisServer: vi.fn(async () => {
        throw new Error('listen EADDRINUSE: address already in use 127.0.0.1:4321');
      }) as unknown as VisDeps['startVisServer'],
      stderr: {
        write: (s: string) => {
          errored.push(s);
          return true;
        },
      },
      waitForShutdown: vi.fn(async () => {}),
    });
    await handleVis(deps, { open: true, port: 4321 });
    expect(errored.join('')).toContain('Failed to start kimi vis');
    expect(errored.join('')).toContain('EADDRINUSE');
    expect(deps.exit).toHaveBeenCalledWith(1);
    expect(opened).toEqual([]);
    expect(deps.waitForShutdown).not.toHaveBeenCalled();
  });

  it('passes the port, host and session of kimi vis on and gives the link when no browser opens', async () => {
    const err: string[] = [];
    const { deps, out } = makeDeps({
      openUrl: async () => {
        throw new Error('no browser');
      },
      stderr: { write: (chunk) => err.push(chunk) > 0 },
    });
    const program = new Command();
    registerVisCommand(program, deps);

    await program.parseAsync(['node', 'kimi', 'vis', '--port', '4321', '--host', '0.0.0.0', 'sess/1']);

    expect(deps.startVisServer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ homeDir: '/home/k', port: 4321, host: '0.0.0.0' }),
    );
    expect(err).toEqual([
      'Could not open a browser; visit http://127.0.0.1:41234/sessions/sess%2F1 manually.\n',
    ]);
    expect(out).toContain('Press Ctrl-C to stop.\n');
    expect(deps.exit).not.toHaveBeenCalled();
  });

  it('keeps kimi vis --no-open running until Ctrl-C, then closes the server', async () => {
    const signals = new EventEmitter();
    vi.spyOn(process, 'on').mockImplementation((event, listener) => {
      signals.on(event, listener);
      return process;
    });
    vi.spyOn(process, 'off').mockImplementation((event, listener) => {
      signals.off(event, listener);
      return process;
    });
    const close = vi.fn(async () => {});
    const { deps, opened } = makeDeps({
      startVisServer: async () => ({ port: 41234, host: '127.0.0.1', url: 'http://127.0.0.1:41234/', close }),
    });
    const program = new Command();
    registerVisCommand(program, { ...deps, waitForShutdown: undefined });

    const running = program.parseAsync(['node', 'kimi', 'vis', '--no-open']);
    await vi.waitFor(() => {
      expect(signals.listenerCount('SIGINT')).toBe(1);
    });
    expect(close).not.toHaveBeenCalled();
    signals.emit('SIGINT');
    await running;

    expect(close).toHaveBeenCalledOnce();
    expect(opened).toEqual([]);
    expect(signals.listenerCount('SIGINT')).toBe(0);
  });
});
