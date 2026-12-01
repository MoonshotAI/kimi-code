/**
 * Tests for the `kimi web` Commander wiring and its subcommands.
 *
 * These tests don't actually start the server — the foreground runner is
 * injected, so they verify option parsing, the ready banner / one-line ready
 * output, browser opening, and the rotate-token / deprecated `kimi server kill`
 * subcommands against fake deps.
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as childProcessModule from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { HOST_API_LEVEL, HOST_PROTOCOL_VERSION } from '@moonshot-ai/kap-server';
import { resetCapabilitiesCache } from '@moonshot-ai/pi-tui';
import chalk, { Chalk } from 'chalk';
import { Command } from 'commander';

import { registerWebCommand } from '#/cli/sub/web';
import {
  daemonSocketPath,
  ensureDaemon,
  type DaemonConnection,
  type EnsureDaemonDeps,
} from '#/cli/sub/web/ensure-daemon';
import { type LegacyKillDeps } from '#/cli/sub/web/legacy-kill';
import {
  type RemoteControlCloseReason,
  type RemoteControlStatus,
} from '#/cli/sub/web/remote-control';
import { type WebCommandDeps } from '#/cli/sub/web/run';
import { type ParsedServerOptions } from '#/cli/sub/web/shared';
import { darkColors } from '#/tui/theme/colors';
import { setEnv, restoreEnvs } from '#test/helpers/stubs';
import { waitForAssertion } from '#test/helpers/waitFor';

void mock.module('node:child_process', () => ({ ...childProcessModule, spawn: mock() }));

function stripAnsi(text: string): string {
  return text.replaceAll(/\[[0-9;]*m/g, '');
}

function makeProgram(): Command {
  // `commander` exitOverride avoids killing the test runner when --help/error fires.
  const program = new Command('kimi').exitOverride();
  registerWebCommand(program);
  return program;
}

type ForegroundRunner = NonNullable<WebCommandDeps['startServerForeground']>;

/**
 * Fake foreground runner: records the parsed options and fires `onReady` with
 * a fixed origin, then returns (the real runner blocks until SIGINT/SIGTERM).
 */
function makeRunner(origin = 'http://127.0.0.1:58627'): {
  runner: ForegroundRunner;
  calls: { options: ParsedServerOptions | undefined };
} {
  const calls: { options: ParsedServerOptions | undefined } = { options: undefined };
  const runner: ForegroundRunner = async (options, hooks) => {
    calls.options = options;
    await hooks?.onReady?.(origin);
    return undefined as never;
  };
  return { runner, calls };
}

/** Capturing stdout/stderr pair for `WebCommandDeps`. */
function makeIo(): {
  stdout: Pick<NodeJS.WriteStream, 'write'>;
  stderr: Pick<NodeJS.WriteStream, 'write'>;
  readStdout(): string;
} {
  let out = '';
  return {
    stdout: {
      write(chunk: string | Uint8Array) {
        out += String(chunk);
        return true;
      },
    },
    stderr: {
      write() {
        return true;
      },
    },
    readStdout: () => out,
  };
}

describe('kimi web', () => {
  it('registers the `web` command with only the rotate-token subcommand', () => {
    const program = makeProgram();
    const web = program.commands.find((c) => c.name() === 'web');
    expect(web).toBeDefined();
    const subs = web?.commands.map((c) => c.name()).toSorted();
    // Foreground servers stop with Ctrl+C, so there is no kill/ps.
    expect(subs).toEqual(['rotate-token']);
  });

  it('exposes the foreground server options on `web` itself', () => {
    const program = makeProgram();
    const web = program.commands.find((c) => c.name() === 'web');
    expect(web).toBeDefined();
    const longs = web!.options.map((o) => o.long).filter(Boolean);
    expect(longs).toContain('--port');
    expect(longs).toContain('--host');
    expect(longs).toContain('--allowed-host');
    expect(longs).toContain('--insecure-no-tls');
    expect(longs).toContain('--allow-remote-shutdown');
    expect(longs).toContain('--dangerous-bypass-auth');
    expect(longs).toContain('--log-level');
    expect(longs).toContain('--debug-endpoints');
    expect(longs).toContain('--web-title');
    const remoteControl = web!.options.find((option) => option.long === '--remote-control');
    expect(remoteControl?.short).toBe('--rc');
    // web opens the browser by default → the option is the negative --no-open.
    expect(longs).toContain('--no-open');
    // The background/daemon era flags are gone: the server always runs in the
    // foreground.
    expect(longs).not.toContain('--foreground');
    expect(longs).not.toContain('--keep-alive');
    expect(longs).not.toContain('--daemon');
    expect(longs).not.toContain('--idle-grace-ms');
    expect(longs).not.toContain('--allow-remote-terminals');
  });

  it('exposes the hidden foreground `kimi server` command with --open', () => {
    const program = makeProgram();
    const server = program.commands.find((command) => command.name() === 'server');
    expect(server).toBeDefined();
    const longs = server!.options.map((option) => option.long).filter(Boolean);
    expect(longs).toContain('--open');
    expect(longs).toContain('--no-open');
    expect(longs).toContain('--json');
  });

  it('exposes the hidden socket options on both foreground commands', () => {
    const program = makeProgram();
    for (const name of ['web', 'server']) {
      const command = program.commands.find((c) => c.name() === name);
      expect(command).toBeDefined();
      const longs = command!.options.map((option) => option.long).filter(Boolean);
      expect(longs).toContain('--socket');
      expect(longs).toContain('--managed-by');
    }
  });

  it('runs `kimi server` with `open: false` by default and `kimi web` with `open: true`', async () => {
    const program = makeProgram();
    const server = program.commands.find((c) => c.name() === 'server');
    const web = program.commands.find((c) => c.name() === 'web');
    expect(server).toBeDefined();
    expect(web).toBeDefined();
    expect(server?.commands.map((c) => c.name()).toSorted()).toEqual([
      'ensure-daemon',
      'kill',
      'log-cap',
      'rotate-token',
    ]);
    let parsedOpts: Record<string, unknown> | undefined;
    server!.action((opts: Record<string, unknown>) => {
      parsedOpts = opts;
    });
    web!.action((opts: Record<string, unknown>) => {
      parsedOpts = opts;
    });
    await program.parseAsync(['node', 'kimi', 'server', '--port', '59000']);
    expect(parsedOpts).toMatchObject({ port: '59000', open: false });

    await program.parseAsync(['node', 'kimi', 'server', '--open']);
    expect(parsedOpts).toMatchObject({ open: true });

    await program.parseAsync(['node', 'kimi', 'web', '--port', '59001']);
    expect(parsedOpts).toMatchObject({ port: '59001', open: true });
  });

  it('reports the host protocol from `kimi server ensure-daemon --probe` without starting a server', async () => {
    const write = spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await makeProgram().parseAsync(['node', 'kimi', 'server', 'ensure-daemon', '--probe']);
      const line = String(write.mock.calls.at(-1)?.[0]);
      expect(line.startsWith('__KIMI_ENSURE_DAEMON__')).toBe(true);
      const payload = JSON.parse(line.slice('__KIMI_ENSURE_DAEMON__'.length)) as Record<
        string,
        unknown
      >;
      expect(payload).toEqual({
        protocol: HOST_PROTOCOL_VERSION,
        api_level: HOST_API_LEVEL,
        version: expect.any(String),
      });
    } finally {
      write.mockRestore();
    }
  });
});

describe('`kimi web --json`', () => {
  it('formats a single loopback boot line with the websocket url', async () => {
    const { formatJsonBootLine } = await import('#/cli/sub/web/run');
    const line = formatJsonBootLine('http://0.0.0.0:4321/', 'tok');
    expect(JSON.parse(line)).toEqual({
      origin: 'http://127.0.0.1:4321',
      ws_url: 'ws://127.0.0.1:4321/api/v1/ws',
      token: 'tok',
      kimi_agent_protocol_version: expect.any(String),
    });
  });

  it('emits one json line with an ephemeral token and does not open the browser', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner, calls } = makeRunner('http://0.0.0.0:4321');
    const { stdout, stderr, readStdout } = makeIo();
    const openUrl = mock();

    await handleWebCommand(
      { json: true },
      { startServerForeground: runner, openUrl, stdout, stderr },
    );

    expect(calls.options?.skipInstanceRegistry).toBe(true);
    expect(calls.options?.logToStderr).toBe(true);
    const token = calls.options?.authTokenService?.getToken();
    if (token === undefined) throw new Error('expected an ephemeral token');
    expect(await calls.options?.authTokenService?.isValid(token)).toBe(true);
    expect(await calls.options?.authTokenService?.isValid('wrong')).toBe(false);
    expect(JSON.parse(readStdout())).toEqual({
      origin: 'http://127.0.0.1:4321',
      ws_url: 'ws://127.0.0.1:4321/api/v1/ws',
      token,
      kimi_agent_protocol_version: expect.any(String),
    });
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('rejects incompatible flags in json mode', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner();
    const { stdout, stderr } = makeIo();
    await expect(
      handleWebCommand(
        { json: true, remoteControl: true },
        { startServerForeground: runner, openUrl: mock(), stdout, stderr },
      ),
    ).rejects.toThrow('--remote-control');
  });
});

describe('`kimi web` ready banner', () => {
  it('prints the TUI-style ready panel once listening', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    // The runner reports the actual bound origin — the banner must take the
    // port from it, not from the requested --port.
    const { runner } = makeRunner('http://127.0.0.1:58628');
    const { stdout, stderr, readStdout } = makeIo();

    await handleWebCommand(
      { port: '58627', open: false },
      {
        startServerForeground: runner,
        resolveToken: () => 'tok',
        openUrl: mock(),
        stdout,
        stderr,
      },
    );

    const plain = stripAnsi(readStdout());
    expect(plain).toContain('Kimi server ready');
    expect(plain).toContain('Local:');
    expect(plain).toContain('http://127.0.0.1:58628/#token=tok');
    expect(plain).toContain('Token:');
    // Loopback bind shows a Network hint for enabling network access.
    expect(plain).toContain('Network:');
    expect(plain).toContain('use --host to enable');
    expect(plain).toContain('Logs:');
    expect(plain).toContain('off');
    expect(plain).toContain('Stop:');
    expect(plain).toContain('Ctrl+C');
    // No bordered panel (the token URL must print in full for copying), but
    // the Kimi sprite stays next to the title.
    expect(plain).not.toContain('╭');
    expect(plain).not.toContain('╰');
    expect(plain).toContain('▐█▛█▛█▌');
    expect(plain).toContain('▐█████▌');
    expect(plain).not.toContain('Kimi server:');

    // Title is above the URLs; Logs/Stop are at the bottom.
    expect(plain.indexOf('Kimi server ready')).toBeLessThan(plain.indexOf('Local:'));
    expect(plain.indexOf('Logs:')).toBeLessThan(plain.indexOf('Stop:'));
  });

  it('uses the TUI dark palette for the ready banner', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner();
    const { stdout, stderr, readStdout } = makeIo();
    const previousChalkLevel = chalk.level;
    chalk.level = 3;

    try {
      await handleWebCommand(
        { port: '58627', host: '127.0.0.1', open: false },
        { startServerForeground: runner, openUrl: mock(), stdout, stderr },
      );
    } finally {
      chalk.level = previousChalkLevel;
    }

    const out = readStdout();
    const color = new Chalk({ level: 3 });
    expect(out).toContain(color.hex(darkColors.primary)('▐█▛█▛█▌'));
    expect(out).toContain(color.bold.hex(darkColors.primary)('Kimi server ready'));
    expect(out).toContain(color.hex(darkColors.accent)('http://127.0.0.1:58627/'));
    expect(out).toContain(color.bold.hex(darkColors.textDim)('Local:    '));
    expect(out).toContain(color.hex(darkColors.textMuted)('off'));
  });

  it('renders the bypass danger notice in the error color', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner();
    const { stdout, stderr, readStdout } = makeIo();
    const previousChalkLevel = chalk.level;
    chalk.level = 3;

    try {
      await handleWebCommand(
        { port: '58627', dangerousBypassAuth: true, open: false },
        { startServerForeground: runner, openUrl: mock(), stdout, stderr },
      );
    } finally {
      chalk.level = previousChalkLevel;
    }

    const color = new Chalk({ level: 3 });
    expect(readStdout()).toContain(
      color.bold.hex(darkColors.error)(
        '⚠ DANGER: authentication is DISABLED (--dangerous-bypass-auth).',
      ),
    );
  });

  it('prints the danger notice and suppresses the token when auth is bypassed', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner();
    const { stdout, stderr, readStdout } = makeIo();
    const openUrl = mock();

    await handleWebCommand(
      { port: '58627', host: '127.0.0.1', dangerousBypassAuth: true, open: true },
      {
        startServerForeground: runner,
        resolveToken: () => 'tok',
        openUrl,
        stdout,
        stderr,
      },
    );

    const plain = stripAnsi(readStdout());
    // Red, impossible-to-miss danger notice.
    expect(plain).toContain('DANGER: authentication is DISABLED');
    expect(plain).toContain('--dangerous-bypass-auth');
    expect(plain).toContain('Ctrl+C');
    // The token is irrelevant when bypassed — neither printed nor carried in
    // any URL (so it cannot leak via copy/paste of the banner).
    expect(plain).not.toContain('tok');
    expect(plain).not.toContain('#token=');
    // The opened browser URL carries no token fragment either.
    expect(openUrl).toHaveBeenCalledWith('http://127.0.0.1:58627');
  });
});

describe('ready banner reflects the bind class', () => {
  it('lists Local + Network addresses for a 0.0.0.0 bind (Vite-style)', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner('http://0.0.0.0:58627');
    const { stdout, stderr, readStdout } = makeIo();

    await handleWebCommand(
      { host: '0.0.0.0', open: false },
      {
        startServerForeground: runner,
        resolveToken: () => 'tok-xyz',
        networkAddresses: [
          { address: '192.0.2.66', family: 'IPv4' },
          { address: '198.51.100.216', family: 'IPv4' },
        ],
        openUrl: mock(),
        stdout,
        stderr,
      },
    );

    const raw = stripAnsi(readStdout());
    expect(raw).toContain('Kimi server ready');
    expect(raw).toContain('Local:');
    expect(raw).toContain('Network:');
    // Full token-bearing URLs are printed plainly (no box, no truncation) so
    // they are easy to copy.
    expect(raw).toContain('http://localhost:58627/#token=tok-xyz');
    expect(raw).toContain('http://192.0.2.66:58627/#token=tok-xyz');
    expect(raw).toContain('http://198.51.100.216:58627/#token=tok-xyz');
    expect(raw).toContain('Token:');
    expect(raw).toContain('tok-xyz');
    expect(raw).not.toContain('╭');
  });

  it('lists only the Local URL for a 127.0.0.1 bind', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner('http://127.0.0.1:58627');
    const { stdout, stderr, readStdout } = makeIo();

    await handleWebCommand(
      { host: '127.0.0.1', open: false },
      {
        startServerForeground: runner,
        resolveToken: () => 'tok-loop',
        // Injected interface addresses must NOT leak into a loopback banner.
        networkAddresses: [{ address: '192.0.2.66', family: 'IPv4' }],
        openUrl: mock(),
        stdout,
        stderr,
      },
    );

    const raw = stripAnsi(readStdout());
    expect(raw).toContain('Kimi server ready');
    expect(raw).toContain('Local:');
    expect(raw).toContain('http://127.0.0.1:58627/#token=tok-loop');
    expect(raw).toContain('Token:');
    expect(raw).toContain('tok-loop');
    // No network URLs on a loopback bind — just the "off" hint.
    expect(raw).toContain('use --host to enable');
    expect(raw).not.toContain('Network:  http');
    expect(raw).not.toContain('192.0.2.66');
    expect(raw).not.toContain('╭');
  });
});

describe('`kimi web` opens the browser', () => {
  afterEach(() => {
    restoreEnvs();
    resetCapabilitiesCache();
  });

  it('opens the Web UI URL with the #token= fragment by default', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner();
    const { stdout, stderr } = makeIo();
    const openUrl = mock();

    await handleWebCommand(
      { port: '58627', open: true },
      {
        startServerForeground: runner,
        resolveToken: () => 'tok-xyz',
        openUrl,
        stdout,
        stderr,
      },
    );

    expect(openUrl).toHaveBeenCalledWith('http://127.0.0.1:58627/#token=tok-xyz');
  });

  it('opens the plain origin when no token is resolvable', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner();
    const { stdout, stderr } = makeIo();
    const openUrl = mock();

    await handleWebCommand(
      { port: '58627', open: true },
      {
        startServerForeground: runner,
        resolveToken: () => undefined,
        openUrl,
        stdout,
        stderr,
      },
    );

    expect(openUrl).toHaveBeenCalledWith('http://127.0.0.1:58627');
  });

  it('opens localhost rather than the wildcard bind address', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner('http://0.0.0.0:58627');
    const { stdout, stderr } = makeIo();
    const openUrl = mock();

    await handleWebCommand(
      { host: '0.0.0.0', open: true },
      {
        startServerForeground: runner,
        resolveToken: () => 'tok-xyz',
        openUrl,
        stdout,
        stderr,
      },
    );

    expect(openUrl).toHaveBeenCalledWith('http://localhost:58627/#token=tok-xyz');
  });

  it('opens localhost for a wildcard IPv6 bind', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner('http://:::58627');
    const { stdout, stderr } = makeIo();
    const openUrl = mock();

    await handleWebCommand(
      { host: '::', open: true },
      {
        startServerForeground: runner,
        resolveToken: () => undefined,
        openUrl,
        stdout,
        stderr,
      },
    );

    expect(openUrl).toHaveBeenCalledWith('http://localhost:58627');
  });

  it('does not open the browser when open is false', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner('http://127.0.0.1:9000');
    const { stdout, stderr } = makeIo();
    const openUrl = mock();

    await handleWebCommand(
      { port: '58627', open: false },
      { startServerForeground: runner, openUrl, stdout, stderr },
    );

    expect(openUrl).not.toHaveBeenCalled();
  });

  it('maps --remote-control and --rc to the same option', () => {
    for (const flag of ['--remote-control', '--rc']) {
      const program = makeProgram();
      const web = program.commands.find((command) => command.name() === 'web')!;
      web.parseOptions([flag]);
      expect(web.opts()).toMatchObject({ remoteControl: true });
    }
  });

  it('rejects Remote Control on a non-loopback host', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner();
    const { stdout, stderr } = makeIo();

    await expect(
      handleWebCommand(
        { remoteControl: true, host: '0.0.0.0', open: false },
        { startServerForeground: runner, openUrl: mock(), stdout, stderr },
      ),
    ).rejects.toThrow('--remote-control requires a loopback host.');
  });

  it('requests foreground shutdown when the relay takes the device offline', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const home = mkdtempSync(join(tmpdir(), 'kimi-web-rc-'));
    setEnv('KIMI_CODE_HOME', home);
    const { stdout, stderr, readStdout } = makeIo();
    const requestShutdown = mock();
    const runner: ForegroundRunner = async (_options, hooks) => {
      await hooks?.onReady?.('http://127.0.0.1:58627', { requestShutdown });
      return undefined as never;
    };
    let emitStatus: ((status: RemoteControlStatus) => void) | undefined;
    let resolveClosed: ((reason: RemoteControlCloseReason) => void) | undefined;
    const startRemoteControl: WebCommandDeps['startRemoteControl'] = async (options) => {
      emitStatus = options.onStatus;
      return {
        deviceId: 'device-1',
        deviceName: 'example-device',
        url: 'https://example.test/devices/device-1/?rc=1&from=kimi_code_cli',
        relayOrigin: 'https://example.test',
        closed: new Promise<RemoteControlCloseReason>((resolve) => {
          resolveClosed = resolve;
        }),
        close: async () => {},
      };
    };

    try {
      await handleWebCommand(
        { remoteControl: true, open: false },
        {
          startServerForeground: runner,
          startRemoteControl,
          resolveToken: () => 'tok',
          openUrl: mock(),
          stdout,
          stderr,
        },
      );

      emitStatus?.('relay_terminated');
      resolveClosed?.('user_requested');
      await waitForAssertion(() => {
        expect(requestShutdown).toHaveBeenCalledWith('remote_control_user_requested');
      });
      expect(readStdout()).toContain('offline');
      expect(readStdout()).not.toContain('reconnecting');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('does not request shutdown when the tunnel closes locally', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const home = mkdtempSync(join(tmpdir(), 'kimi-web-rc-'));
    setEnv('KIMI_CODE_HOME', home);
    const { stdout, stderr } = makeIo();
    const requestShutdown = mock();
    const runner: ForegroundRunner = async (_options, hooks) => {
      await hooks?.onReady?.('http://127.0.0.1:58627', { requestShutdown });
      return undefined as never;
    };
    let resolveClosed: ((reason: RemoteControlCloseReason) => void) | undefined;
    const startRemoteControl: WebCommandDeps['startRemoteControl'] = async () => ({
      deviceId: 'device-1',
      deviceName: 'example-device',
      url: 'https://example.test/devices/device-1/?rc=1&from=kimi_code_cli',
      relayOrigin: 'https://example.test',
      closed: new Promise<RemoteControlCloseReason>((resolve) => {
        resolveClosed = resolve;
      }),
      close: async () => {},
    });

    try {
      await handleWebCommand(
        { remoteControl: true, open: false },
        {
          startServerForeground: runner,
          startRemoteControl,
          resolveToken: () => 'tok',
          openUrl: mock(),
          stdout,
          stderr,
        },
      );

      resolveClosed?.('local_close');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(requestShutdown).not.toHaveBeenCalled();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('shows --remote-control in help', () => {
    const remoteControlOption = makeProgram()
      .commands.find((command) => command.name() === 'web')!
      .options.find((option) => option.long === '--remote-control');
    expect(remoteControlOption?.hidden).toBeFalsy();
  });
});

describe('kimi rc', () => {
  afterEach(() => {
    restoreEnvs();
  });

  it('registers `rc` with the `remote` alias and the web server options, without a --remote-control flag', () => {
    const program = makeProgram();
    const rc = program.commands.find((c) => c.name() === 'rc');
    expect(rc).toBeDefined();
    expect(rc!.alias()).toBe('remote');
    const longs = rc!.options.map((o) => o.long).filter(Boolean);
    expect(longs).toContain('--port');
    expect(longs).toContain('--host');
    expect(longs).toContain('--no-open');
    expect(longs).not.toContain('--remote-control');
  });

  it('shows `rc` in help', () => {
    expect(makeProgram().helpInformation()).toContain('rc|remote');
  });

  it('forces Remote Control for both `rc` and `remote`', async () => {
    for (const name of ['rc', 'remote']) {
      const program = makeProgram();
      let stderr = '';
      const errSpy = spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        stderr += String(chunk);
        return true;
      });
      const exitSpy = spyOn(process, 'exit').mockImplementation(() => undefined as never);
      try {
        await program.parseAsync(['node', 'kimi', name, '--host', '0.0.0.0']);
      } finally {
        errSpy.mockRestore();
        exitSpy.mockRestore();
      }
      // The loopback check only runs when remoteControl was forced on.
      expect(stderr).toContain('--remote-control requires a loopback host.');
    }
  });
});

describe('`kimi web` option threading', () => {
  it('threads the CLI flags into the foreground runner options', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner, calls } = makeRunner();
    const { stdout, stderr } = makeIo();

    await handleWebCommand(
      {
        port: '59000',
        host: '0.0.0.0',
        insecureNoTls: true,
        allowedHost: ['.example.com'],
        dangerousBypassAuth: true,
        debugEndpoints: true,
        allowRemoteShutdown: true,
        open: false,
      },
      { startServerForeground: runner, openUrl: mock(), stdout, stderr },
    );

    expect(calls.options).toEqual({
      host: '0.0.0.0',
      port: 59000,
      logLevel: 'silent',
      debugEndpoints: true,
      insecureNoTls: true,
      allowRemoteShutdown: true,
      dangerousBypassAuth: true,
      allowedHosts: ['.example.com'],
    });
  });

  it('defaults the host to 127.0.0.1 and insecureNoTls to true', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner, calls } = makeRunner();
    const { stdout, stderr } = makeIo();

    await handleWebCommand(
      { port: '58627', open: false },
      { startServerForeground: runner, openUrl: mock(), stdout, stderr },
    );

    expect(calls.options).toMatchObject({
      host: '127.0.0.1',
      insecureNoTls: true,
      logLevel: 'silent',
    });
  });

  it('maps a bare --host to the default LAN host', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner, calls } = makeRunner();
    const { stdout, stderr } = makeIo();

    await handleWebCommand(
      { port: '58627', host: true, open: false },
      { startServerForeground: runner, openUrl: mock(), stdout, stderr },
    );

    expect(calls.options).toMatchObject({ host: '0.0.0.0', insecureNoTls: true });
  });

  it('passes --log-level through to the runner', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner, calls } = makeRunner();
    const { stdout, stderr } = makeIo();

    await handleWebCommand(
      { port: '58627', logLevel: 'debug', open: false },
      { startServerForeground: runner, openUrl: mock(), stdout, stderr },
    );

    expect(calls.options).toMatchObject({ logLevel: 'debug' });
  });

  it('passes --web-title through to the runner', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner, calls } = makeRunner();
    const { stdout, stderr } = makeIo();

    await handleWebCommand(
      { port: '58627', webTitle: 'My Dev Box', open: false },
      { startServerForeground: runner, openUrl: mock(), stdout, stderr },
    );

    expect(calls.options).toMatchObject({ webTitle: 'My Dev Box' });
  });

  it('leaves webTitle undefined when --web-title is not passed', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner, calls } = makeRunner();
    const { stdout, stderr } = makeIo();

    await handleWebCommand(
      { port: '58627', open: false },
      { startServerForeground: runner, openUrl: mock(), stdout, stderr },
    );

    expect(calls.options?.webTitle).toBeUndefined();
  });

  it('rejects an invalid --log-level before calling the runner', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const startServerForeground = mock(async () => undefined as never);
    const { stdout, stderr } = makeIo();

    await expect(
      handleWebCommand(
        { logLevel: 'shout', open: false },
        { startServerForeground, openUrl: mock(), stdout, stderr },
      ),
    ).rejects.toThrow(/invalid --log-level/);
    expect(startServerForeground).not.toHaveBeenCalled();
  });

  it('prints the one-line ready line instead of the full banner with a non-default --log-level', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner } = makeRunner();
    const { stdout, stderr, readStdout } = makeIo();

    await handleWebCommand(
      { port: '58627', logLevel: 'info', open: false },
      {
        startServerForeground: runner,
        resolveToken: () => 'tok',
        openUrl: mock(),
        stdout,
        stderr,
      },
    );

    const plain = stripAnsi(readStdout());
    expect(plain).toContain('Kimi server: http://127.0.0.1:58627/#token=tok');
    expect(plain).not.toContain('Kimi server ready');
    expect(plain).not.toContain('Local:');
  });

  it('parses comma-separated --allowed-host values', async () => {
    const { parseAllowedHostArgs } = await import('#/cli/sub/web/shared');
    expect(parseAllowedHostArgs(['.example.com, app.example.com'])).toEqual([
      '.example.com',
      'app.example.com',
    ]);
  });
});

describe('shared parsers stay strict', () => {
  it('rejects out-of-range --port', async () => {
    const { parsePort } = await import('#/cli/sub/web/shared');
    expect(() => parsePort('99999', '--port', 58627)).toThrow(/invalid --port/);
    expect(() => parsePort('-1', '--port', 58627)).toThrow(/invalid --port/);
    expect(parsePort(undefined, '--port', 58627)).toBe(58627);
    expect(parsePort('8080', '--port', 58627)).toBe(8080);
  });

  it('rejects a --port that is not a plain decimal integer', async () => {
    const { parsePort } = await import('#/cli/sub/web/shared');
    expect(() => parsePort('80abc', '--port', 58627)).toThrow(/invalid --port/);
    expect(() => parsePort('1e3', '--port', 58627)).toThrow(/invalid --port/);
    expect(() => parsePort('0x50', '--port', 58627)).toThrow(/invalid --port/);
    expect(() => parsePort('', '--port', 58627)).toThrow(/invalid --port/);
    expect(parsePort(' 8080 ', '--port', 58627)).toBe(8080);
  });

  it('rejects unknown --log-level values', async () => {
    const { parseLogLevel } = await import('#/cli/sub/web/shared');
    expect(() => parseLogLevel('shout')).toThrow(/invalid --log-level/);
    expect(parseLogLevel(undefined)).toBe('info');
    expect(parseLogLevel('debug')).toBe('debug');
  });
});

describe('server web asset directory resolution', () => {
  it('uses extracted SEA web assets when available', async () => {
    const { resolveServerWebAssetsDir } = await import('#/cli/sub/web/run');
    expect(resolveServerWebAssetsDir('/cache/kimi/dist-web')).toBe('/cache/kimi/dist-web');
  });

  it('falls back to package dist-web outside SEA mode', async () => {
    const { resolveServerWebAssetsDir } = await import('#/cli/sub/web/run');
    expect(resolveServerWebAssetsDir(null)).toMatch(/[/\\]dist-web$/);
  });

  it('returns the assets dir when it is built, dev mode or not', async () => {
    const { serverWebAssetsDir } = await import('#/cli/sub/web/run');
    const dir = mkdtempSync(join(tmpdir(), 'kimi-web-assets-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<html></html>');
      expect(serverWebAssetsDir({}, dir)).toBe(dir);
      expect(serverWebAssetsDir({ KIMI_CODE_DEV_SERVER: '1' }, dir)).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires built assets outside dev mode', async () => {
    const { serverWebAssetsDir } = await import('#/cli/sub/web/run');
    const dir = mkdtempSync(join(tmpdir(), 'kimi-web-assets-'));
    try {
      expect(serverWebAssetsDir({}, dir)).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tolerates missing assets in dev mode (API-only server)', async () => {
    const { serverWebAssetsDir } = await import('#/cli/sub/web/run');
    const dir = mkdtempSync(join(tmpdir(), 'kimi-web-assets-'));
    try {
      expect(serverWebAssetsDir({ KIMI_CODE_DEV_SERVER: '1' }, dir)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function makeLegacyKillDeps(overrides: Partial<LegacyKillDeps> = {}): {
  deps: LegacyKillDeps;
  writes: string[];
  errors: string[];
  signals: Array<{ pid: number; signal: NodeJS.Signals }>;
  state: { shutdownCalls: number; removeCalls: number };
  clock: { t: number };
} {
  const writes: string[] = [];
  const errors: string[] = [];
  const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
  const state = { shutdownCalls: 0, removeCalls: 0 };
  const clock = { t: 0 };
  const deps: LegacyKillDeps = {
    readLock: async () => undefined,
    removeLock: async () => {
      state.removeCalls += 1;
    },
    requestShutdown: async () => {
      state.shutdownCalls += 1;
    },
    confirmServer: async () => true,
    resolveToken: () => undefined,
    signalPid: (pid, signal) => {
      signals.push({ pid, signal });
      return true;
    },
    pidAlive: () => false,
    sleep: async (ms) => {
      clock.t += ms;
    },
    stdout: {
      write(chunk: string | Uint8Array) {
        writes.push(String(chunk));
        return true;
      },
    },
    stderr: {
      write(chunk: string | Uint8Array) {
        errors.push(String(chunk));
        return true;
      },
    },
    now: () => clock.t,
    ...overrides,
  };
  return { deps, writes, errors, signals, state, clock };
}

describe('`kimi server kill` (deprecated, legacy servers only)', () => {
  const legacyLock = { pid: 1234, host: '127.0.0.1', port: 58627 };

  it('registers the legacy kill cleanup command on `kimi server`', () => {
    const program = makeProgram();
    const server = program.commands.find((c) => c.name() === 'server');
    expect(server).toBeDefined();
    expect(server?.commands.map((c) => c.name())).toContain('kill');
  });

  it('prints a deprecation notice naming the 0.28.0 cutoff on every run', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const { deps, errors } = makeLegacyKillDeps();

    await handleLegacyKillCommand(deps);

    const notice = errors.join('');
    expect(notice).toContain('deprecated');
    expect(notice).toContain('0.28.0');
    expect(notice).toContain('Ctrl+C');
  });

  it('prints "No running legacy Kimi server." and sends no signal when no lock exists', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const { deps, writes, signals } = makeLegacyKillDeps({ readLock: async () => undefined });

    await handleLegacyKillCommand(deps);

    expect(writes.join('')).toContain('No running legacy Kimi server.');
    expect(signals).toEqual([]);
  });

  it('sweeps a stale lock whose pid is already dead', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const { deps, writes, signals, state } = makeLegacyKillDeps({
      readLock: async () => legacyLock,
      pidAlive: () => false,
    });

    await handleLegacyKillCommand(deps);

    expect(writes.join('')).toContain('No running legacy Kimi server.');
    expect(signals).toEqual([]);
    expect(state.shutdownCalls).toBe(0);
    expect(state.removeCalls).toBe(1);
  });

  it('attempts the API shutdown, then stops after SIGTERM when the pid exits promptly', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const { deps, writes, signals, state, clock } = makeLegacyKillDeps({
      readLock: async () => legacyLock,
      pidAlive: () => clock.t < 50,
    });

    await handleLegacyKillCommand(deps);

    expect(state.shutdownCalls).toBe(1);
    expect(signals).toEqual([{ pid: 1234, signal: 'SIGTERM' }]);
    expect(writes.join('')).toContain('pid 1234');
    expect(writes.join('')).toContain('stopped.');
    // The lock is removed once the pid is confirmed dead.
    expect(state.removeCalls).toBe(1);
  });

  it('escalates to SIGKILL when the pid survives SIGTERM', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const { deps, writes, signals, clock } = makeLegacyKillDeps({
      readLock: async () => ({ ...legacyLock, pid: 5678 }),
      // Survives the 3s SIGTERM grace, dies during the 2s SIGKILL grace.
      pidAlive: () => clock.t < 3100,
    });

    await handleLegacyKillCommand(deps);

    expect(signals.map((s) => s.signal)).toEqual(['SIGTERM', 'SIGKILL']);
    expect(writes.join('')).toContain('pid 5678');
    expect(writes.join('')).toContain('killed.');
  });

  it('throws a permissions error when the pid survives SIGKILL', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const { deps } = makeLegacyKillDeps({
      readLock: async () => ({ ...legacyLock, pid: 9999 }),
      pidAlive: () => true,
    });

    await expect(handleLegacyKillCommand(deps)).rejects.toThrow(/insufficient permissions/);
  });

  it('refuses to signal a lock that records no port to confirm the pid against', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const { deps, signals, state, writes } = makeLegacyKillDeps({
      readLock: async () => ({ pid: 1234 }),
      pidAlive: () => true,
    });

    await handleLegacyKillCommand(deps);

    expect(state.shutdownCalls).toBe(0);
    expect(signals).toEqual([]);
    expect(state.removeCalls).toBe(0);
    expect(writes.join('')).toContain('No running legacy Kimi server.');
  });

  it('refuses to signal a pid whose recorded origin does not answer as a Kimi server', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const { deps, signals, state, writes } = makeLegacyKillDeps({
      readLock: async () => legacyLock,
      pidAlive: () => true,
      confirmServer: async () => false,
    });

    await handleLegacyKillCommand(deps);

    expect(signals).toEqual([]);
    expect(state.removeCalls).toBe(0);
    expect(writes.join('')).toContain('No running legacy Kimi server.');
  });

  it('confirms the recorded origin before touching the pid', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    const seen: string[] = [];
    const { deps, signals, clock } = makeLegacyKillDeps({
      readLock: async () => legacyLock,
      pidAlive: () => clock.t < 50,
      confirmServer: async (origin) => {
        seen.push(origin);
        return true;
      },
    });

    await handleLegacyKillCommand(deps);

    expect(seen).toEqual(['http://127.0.0.1:58627']);
    expect(signals).toEqual([{ pid: 1234, signal: 'SIGTERM' }]);
  });

  it('passes the resolved token to requestShutdown', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    let seenToken: string | undefined = 'unset';
    const { deps, clock } = makeLegacyKillDeps({
      readLock: async () => legacyLock,
      resolveToken: () => 'tok-123',
      requestShutdown: async (_origin, token) => {
        seenToken = token;
      },
      pidAlive: () => clock.t < 50,
    });

    await handleLegacyKillCommand(deps);

    expect(seenToken).toBe('tok-123');
  });

  it('passes undefined when the token cannot be read (best-effort)', async () => {
    const { handleLegacyKillCommand } = await import('#/cli/sub/web/legacy-kill');
    let seenToken: string | undefined = 'unset';
    const { deps, clock } = makeLegacyKillDeps({
      readLock: async () => legacyLock,
      resolveToken: () => undefined,
      requestShutdown: async (_origin, token) => {
        seenToken = token;
      },
      pidAlive: () => clock.t < 50,
    });

    await handleLegacyKillCommand(deps);

    expect(seenToken).toBeUndefined();
  });
});

describe('`kimi server ensure-daemon`', () => {
  let homeDir: string;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-ensure-daemon-'));
  });

  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  function connection(overrides: Partial<DaemonConnection> = {}): DaemonConnection {
    return {
      stream: new PassThrough(),
      version: '1.0.0',
      stopIfIdle: async () => true,
      close: () => {},
      ...overrides,
    };
  }

  function makeDeps(overrides: Partial<EnsureDaemonDeps> = {}): EnsureDaemonDeps {
    return {
      homeDir,
      version: '1.0.0',
      connectSocket: async () => connection(),
      spawnServer: mock(),
      wait: async () => {},
      ...overrides,
    };
  }

  it('reuses a live daemon socket of the same version without spawning', async () => {
    const conn = connection();
    const deps = makeDeps({ connectSocket: async () => conn });

    await expect(ensureDaemon(deps)).resolves.toEqual({
      version: '1.0.0',
      stream: conn.stream,
    });
    expect(deps.spawnServer).not.toHaveBeenCalled();
  });

  it('spawns a new server when the socket is absent and waits until it connects', async () => {
    let attempts = 0;
    const spawned = connection();
    const deps = makeDeps({
      connectSocket: async () => {
        attempts += 1;
        return attempts >= 4 ? spawned : undefined;
      },
    });

    await expect(ensureDaemon(deps)).resolves.toEqual({
      version: '1.0.0',
      stream: spawned.stream,
    });
    expect(deps.spawnServer).toHaveBeenCalledWith(
      daemonSocketPath(homeDir),
      join(homeDir, 'server', 'ensure-daemon.log'),
      join(homeDir, 'server', 'forwarded-ssh-agent.sock'),
    );
  });

  it('replaces an idle daemon of another version after its socket closes', async () => {
    let state: 'old' | 'draining' | 'closed' | 'new' = 'old';
    const stopIfIdle = mock(async () => {
      state = 'draining';
      return true;
    });
    const spawned = connection();
    const deps = makeDeps({
      connectSocket: async () => {
        if (state === 'old') return connection({ version: '0.9.0', stopIfIdle });
        if (state === 'draining') {
          state = 'closed';
          return connection({ version: '0.9.0' });
        }
        if (state === 'closed') return undefined;
        return spawned;
      },
      spawnServer: mock(() => {
        state = 'new';
      }),
    });

    await expect(ensureDaemon(deps)).resolves.toMatchObject({ version: '1.0.0' });
    expect(stopIfIdle).toHaveBeenCalledTimes(1);
    expect(deps.spawnServer).toHaveBeenCalledTimes(1);
  });

  it('refuses to replace a daemon of another version that still has live work', async () => {
    const deps = makeDeps({
      connectSocket: async () =>
        connection({ version: '0.9.0', stopIfIdle: async () => false }),
    });

    await expect(ensureDaemon(deps)).rejects.toMatchObject({ code: 'version_mismatch_busy' });
    expect(deps.spawnServer).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')(
    'atomically updates the forwarded agent socket symlink when SSH_AUTH_SOCK is present',
    async () => {
      const agentSocket = join(homeDir, 'server', 'forwarded-ssh-agent.sock');
      await ensureDaemon(makeDeps({ sshAuthSock: '/tmp/ssh-1/agent.100' }));
      expect(lstatSync(agentSocket).isSymbolicLink()).toBe(true);
      expect(readlinkSync(agentSocket)).toBe('/tmp/ssh-1/agent.100');

      await ensureDaemon(makeDeps({ sshAuthSock: '/tmp/ssh-2/agent.200' }));
      expect(readlinkSync(agentSocket)).toBe('/tmp/ssh-2/agent.200');

      await ensureDaemon(makeDeps({ sshAuthSock: undefined }));
      expect(readlinkSync(agentSocket)).toBe('/tmp/ssh-2/agent.200');
    },
  );

  it('releases the lock after a failure and clears dead or corrupted lock files', async () => {
    const lockPath = join(homeDir, 'server', 'ensure-daemon.lock');
    await expect(
      ensureDaemon(
        makeDeps({
          connectSocket: async () =>
            connection({ version: '0.9.0', stopIfIdle: async () => false }),
        }),
      ),
    ).rejects.toMatchObject({ code: 'version_mismatch_busy' });
    expect(existsSync(lockPath)).toBe(false);

    writeFileSync(lockPath, '999999999');
    await expect(ensureDaemon(makeDeps())).resolves.toMatchObject({ version: '1.0.0' });
    expect(existsSync(lockPath)).toBe(false);

    writeFileSync(lockPath, '');
    await expect(ensureDaemon(makeDeps())).resolves.toMatchObject({ version: '1.0.0' });
    expect(existsSync(lockPath)).toBe(false);
  });

  it('only releases a lock it still owns', async () => {
    const { acquireLock } = await import('#/cli/sub/web/ensure-daemon');
    const lockPath = join(homeDir, 'server', 'owned.lock');
    const release = await acquireLock(lockPath, async () => {});
    expect(readFileSync(lockPath, 'utf8')).toBe(String(process.pid));

    // Another process took the lock over (e.g. after a stale sweep).
    writeFileSync(lockPath, '424242');
    await release();

    expect(existsSync(lockPath)).toBe(true);
    expect(readFileSync(lockPath, 'utf8')).toBe('424242');
  });

  it('never lets two acquirers hold the same lock at once', async () => {
    const { acquireLock } = await import('#/cli/sub/web/ensure-daemon');
    const lockPath = join(homeDir, 'server', 'concurrent.lock');
    let holders = 0;
    let maxHolders = 0;
    const run = async (): Promise<void> => {
      const release = await acquireLock(
        lockPath,
        () => new Promise<void>((resolve) => setTimeout(resolve, 1)),
      );
      holders += 1;
      maxHolders = Math.max(maxHolders, holders);
      await new Promise((resolve) => setTimeout(resolve, 1));
      holders -= 1;
      await release();
    };

    await Promise.all([run(), run(), run()]);

    expect(maxHolders).toBe(1);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('rotates an oversized daemon log before a new server truncates it', async () => {
    const { rotateDaemonLog } = await import('#/cli/sub/web/ensure-daemon');
    const logPath = join(homeDir, 'server', 'ensure-daemon.log');
    mkdirSync(join(homeDir, 'server'), { recursive: true });

    writeFileSync(logPath, 'small');
    rotateDaemonLog(logPath);
    expect(readFileSync(logPath, 'utf8')).toBe('small');

    const oversized = 8 * 1024 * 1024 + 1;
    writeFileSync(logPath, Buffer.alloc(oversized, 0x61));
    rotateDaemonLog(logPath);

    expect(existsSync(logPath)).toBe(false);
    expect(statSync(`${logPath}.1`).size).toBe(oversized);
  });
});

describe('web startup failure reporting', () => {
  it('keeps the original startup error when the onShutdown hook also throws', async () => {
    const { reportStartupFailure } = await import('#/cli/sub/web/run');
    const original = new Error('onReady exploded');
    let cleanups = 0;

    await expect(
      reportStartupFailure(
        original,
        () => {
          throw new Error('onShutdown exploded');
        },
        async () => {
          cleanups += 1;
        },
      ),
    ).rejects.toBe(original);

    expect(cleanups).toBe(1);
    expect((original as Error & { shutdownError?: Error }).shutdownError?.message).toBe(
      'onShutdown exploded',
    );
  });

  it('keeps the original startup error when a cleanup step throws', async () => {
    const { reportStartupFailure } = await import('#/cli/sub/web/run');
    const original = new Error('onReady exploded');

    await expect(
      reportStartupFailure(
        original,
        async () => {},
        async () => {
          throw new Error('close exploded');
        },
      ),
    ).rejects.toBe(original);

    expect((original as Error & { cleanupError?: Error }).cleanupError?.message).toBe(
      'close exploded',
    );
  });
});

describe('socket-mode foreground options', () => {
  it('forwards --socket and --managed-by and skips the banner and the browser', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    const { runner, calls } = makeRunner('unix:/tmp/kimi.sock');
    const openUrl = mock();
    const io = makeIo();

    await handleWebCommand(
      { socket: '/tmp/kimi.sock', managedBy: 'ensure-daemon', open: true },
      {
        startServerForeground: runner,
        openUrl,
        stdout: io.stdout,
        stderr: io.stderr,
        resolveToken: () => 'tok-xyz',
      },
    );

    expect(calls.options).toMatchObject({
      socketPath: '/tmp/kimi.sock',
      managedBy: 'ensure-daemon',
    });
    expect(openUrl).not.toHaveBeenCalled();
    expect(io.readStdout()).toBe('');
  });

  it('rejects --json together with --socket', async () => {
    const { handleWebCommand } = await import('#/cli/sub/web/run');
    await expect(
      handleWebCommand(
        { socket: '/tmp/kimi.sock', json: true },
        {
          startServerForeground: makeRunner().runner,
          openUrl: mock(),
          stdout: makeIo().stdout,
          stderr: makeIo().stderr,
        },
      ),
    ).rejects.toThrow(/--socket/);
  });
});

describe('readLegacyLock', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kimi-legacy-lock-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('parses a lock written by an old build', async () => {
    const { readLegacyLock } = await import('#/cli/sub/web/legacy-kill');
    const lockPath = join(dir, 'lock');
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 1234, started_at: '2026-01-01T00:00:00.000Z', port: 58627 }),
    );

    await expect(readLegacyLock(lockPath)).resolves.toEqual({
      pid: 1234,
      host: undefined,
      port: 58627,
    });
  });

  it('rejects a corrupt lock whose pid is not a positive integer', async () => {
    const { readLegacyLock } = await import('#/cli/sub/web/legacy-kill');
    const lockPath = join(dir, 'lock');
    // pid 0 / negative pids have process-group semantics on POSIX — the lock
    // must be treated as unusable rather than signaled.
    for (const pid of [0, -1, 1.5, '1234']) {
      writeFileSync(lockPath, JSON.stringify({ pid, port: 58627 }));
      await expect(readLegacyLock(lockPath)).resolves.toBeUndefined();
    }
  });

  it('returns undefined when the lock file is missing or unparseable', async () => {
    const { readLegacyLock } = await import('#/cli/sub/web/legacy-kill');
    await expect(readLegacyLock(join(dir, 'missing'))).resolves.toBeUndefined();
    const lockPath = join(dir, 'lock');
    writeFileSync(lockPath, 'not json');
    await expect(readLegacyLock(lockPath)).resolves.toBeUndefined();
  });
});

describe('resolveServerToken', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kimi-server-token-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the token from <homeDir>/server.token', async () => {
    const { resolveServerToken } = await import('#/cli/sub/web/shared');
    writeFileSync(join(dir, 'server.token'), 'secret-token\n');
    expect(resolveServerToken(dir)).toBe('secret-token');
  });

  it('trims surrounding whitespace', async () => {
    const { resolveServerToken } = await import('#/cli/sub/web/shared');
    writeFileSync(join(dir, 'server.token'), '  tok  \n');
    expect(resolveServerToken(dir)).toBe('tok');
  });

  it('throws a clear error when the token file is missing', async () => {
    const { resolveServerToken } = await import('#/cli/sub/web/shared');
    expect(() => resolveServerToken(dir)).toThrow(/unable to read server token/);
  });
});

describe('authHeaders', () => {
  it('builds a Bearer Authorization header', async () => {
    const { authHeaders } = await import('#/cli/sub/web/shared');
    expect(authHeaders('abc')).toEqual({ Authorization: 'Bearer abc' });
  });
});

describe('buildWebUrl', () => {
  it('carries the token in the URL fragment (not path or query)', async () => {
    const { buildWebUrl } = await import('#/cli/sub/web/run');
    const url = buildWebUrl('http://127.0.0.1:58627', 'abc123');
    expect(url).toBe('http://127.0.0.1:58627/#token=abc123');
    const parsed = new URL(url);
    expect(parsed.hash).toBe('#token=abc123');
    // The token is client-side only: it must NOT appear in the path or query
    // (which WOULD be sent to the server and logged).
    expect(parsed.pathname).not.toContain('abc123');
    expect(parsed.search).not.toContain('abc123');
  });

  it('normalizes a trailing slash', async () => {
    const { buildWebUrl } = await import('#/cli/sub/web/run');
    expect(buildWebUrl('http://127.0.0.1:58627/', 't')).toBe('http://127.0.0.1:58627/#token=t');
  });
});

describe('accessUrlLines', () => {
  it('returns Local + Network lines for a wildcard bind', async () => {
    const { accessUrlLines } = await import('#/cli/sub/web/access-urls');
    const lines = accessUrlLines('0.0.0.0', 58627, 'tok', [
      { address: '192.168.1.5', family: 'IPv4' },
    ]);
    expect(lines).toEqual([
      { label: 'Local:    ', url: 'http://localhost:58627/#token=tok' },
      { label: 'Network:  ', url: 'http://192.168.1.5:58627/#token=tok' },
    ]);
  });

  it('returns a single Local line for a loopback bind', async () => {
    const { accessUrlLines } = await import('#/cli/sub/web/access-urls');
    const lines = accessUrlLines('127.0.0.1', 58627, 'tok');
    expect(lines).toEqual([{ label: 'Local:    ', url: 'http://127.0.0.1:58627/#token=tok' }]);
  });

  it('returns a single URL line for a specific host (no token)', async () => {
    const { accessUrlLines } = await import('#/cli/sub/web/access-urls');
    const lines = accessUrlLines('192.168.1.5', 58627, undefined);
    expect(lines).toEqual([{ label: 'URL:      ', url: 'http://192.168.1.5:58627/' }]);
  });

  it('splitTokenFragment splits off the #token= fragment', async () => {
    const { splitTokenFragment } = await import('#/cli/sub/web/access-urls');
    expect(splitTokenFragment('http://h:1/#token=abc')).toEqual(['http://h:1/', '#token=abc']);
    expect(splitTokenFragment('http://h:1/')).toEqual(['http://h:1/', '']);
  });
});

describe('browserOpenOrigin', () => {
  it('rewrites wildcard bind hosts to localhost on the same port', async () => {
    const { browserOpenOrigin } = await import('#/cli/sub/web/access-urls');
    expect(browserOpenOrigin('http://0.0.0.0:58627')).toBe('http://localhost:58627');
    expect(browserOpenOrigin('http://:::58627')).toBe('http://localhost:58627');
  });

  it('keeps navigable origins unchanged', async () => {
    const { browserOpenOrigin } = await import('#/cli/sub/web/access-urls');
    expect(browserOpenOrigin('http://127.0.0.1:58627')).toBe('http://127.0.0.1:58627');
    expect(browserOpenOrigin('http://192.168.1.5:58627')).toBe('http://192.168.1.5:58627');
    expect(browserOpenOrigin('http://[::1]:58627')).toBe('http://[::1]:58627');
  });
});

describe('formatHostForUrl', () => {
  it('bracket-wraps IPv6 and leaves IPv4 as-is', async () => {
    const { formatHostForUrl } = await import('#/cli/sub/web/networks');
    expect(formatHostForUrl('192.168.1.5', 'IPv4')).toBe('192.168.1.5');
    expect(formatHostForUrl('fe80::1', 'IPv6')).toBe('[fe80::1]');
  });
});

describe('filterDisplayAddresses', () => {
  it('drops IPv6 link-local, de-duplicates, and orders IPv4 before IPv6', async () => {
    const { filterDisplayAddresses } = await import('#/cli/sub/web/networks');
    const out = filterDisplayAddresses([
      { address: 'fe80::ecf3:c2ff:fe9c:11c3', family: 'IPv6' },
      { address: '192.168.1.5', family: 'IPv4' },
      { address: 'fe80::ecf3:c2ff:fe9c:11c3', family: 'IPv6' },
      { address: '10.0.0.1', family: 'IPv4' },
      { address: 'fe80::1', family: 'IPv6' },
      { address: '2001:db8::1', family: 'IPv6' },
    ]);
    expect(out).toEqual([
      { address: '192.168.1.5', family: 'IPv4' },
      { address: '10.0.0.1', family: 'IPv4' },
      { address: '2001:db8::1', family: 'IPv6' },
    ]);
  });
});
