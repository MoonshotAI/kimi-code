import { createKimiServices } from '@moonshot-ai/testkit/services';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection, createServer as createNetServer } from 'node:net';
import { Duplex, duplexPair, PassThrough } from 'node:stream';
import type { OutgoingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

import Fastify, { type FastifyInstance } from 'fastify';
import { FileTokenStorage, KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import { KIMI_REGION_MARKER_FILENAME } from '@moonshot-ai/agent-core-v2/features/serviceRegion/resolve';
import { IConfigService, IOAuthService, hostIdSchema, hostsSectionSchema } from '@moonshot-ai/agent-core-v2';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import WebSocketClient, { WebSocketServer, type WebSocket as NodeWebSocket } from 'ws';

import { ErrorCode } from '../src/protocol/error-codes';
import { HOST_API_LEVEL, HOST_PROTOCOL_VERSION } from '../src/services/hosts/hostProtocol';
import { matchHostProxyPath, proxyHostWebSocket, registerHostProxyRoutes, upstreamHeaders } from '../src/services/hosts/hostProxy';
import { sshMultiplexArgs } from '../src/services/hosts/sshOptions';
import { HostBridgeManager } from '../src/services/hosts/hostBridgeManager';
import { collectSharedProviders } from '../src/services/hosts/hostProviders';
import { hostWireSchema } from '../src/services/hosts/hostsConfig';
import { HostRequestError, type HostHttpRequest, type HostHttpResponse, type HostSession } from '../src/services/hosts/hostSession';
import { StdioHostSession } from '../src/services/hosts/stdioHostSession';
import { HOST_BRIDGE_REMOTE_ADDRESS, JsonlRpcStream, RPC_BACKPRESSURE_TIMEOUT_MS } from '../src/transport/jsonlRpcStream';
import { connectIpcTls } from '../src/transport/ipcTls';
import { startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import {
  HostConnectError,
  SshKapBridge,
  classifySshFailure,
  checkBootstrapOutput,
} from '../src/services/hosts/sshKapBridge';
import { remoteBinCommand, remoteKimiCommand } from '../src/services/hosts/sshRemote';
import {
  attachRpcStream,
  HOST_RPC_MAX_BODY_BYTES,
  startUnixRpcServer,
} from '../src/transport/stdioRpc';

const fakeSshChildren = vi.hoisted(() => new Map<string, { child: ChildProcess; closed: Promise<void> }[]>());

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return {
    ...original,
    spawn: (command: string, ...args: [args?: string[], options?: SpawnOptions] | [options?: SpawnOptions]) => {
      const children = fakeSshChildren.get(command);
      if (!children) return Reflect.apply(original.spawn, undefined, [command, ...args]);
      const [argsOrOptions, options] = args;
      const child = Array.isArray(argsOrOptions)
        ? original.spawn(process.execPath, [command, ...argsOrOptions], options ?? {})
        : original.spawn(process.execPath, [command], argsOrOptions ?? {});
      const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
      children.push({ child, closed });
      return child;
    },
  };
});

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:timers/promises')>()),
  setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal; ref?: boolean }) =>
    new Promise((resolve, reject) => {
      const signal = options?.signal;
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      const abort = () => {
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve(value);
      }, ms);
      if (options?.ref === false) timer.unref?.();
      signal?.addEventListener('abort', abort, { once: true });
    }),
}));

function thrown(run: () => unknown): HostConnectError {
  try {
    run();
  } catch (error) {
    if (error instanceof HostConnectError) return error;
    throw error;
  }
  throw new Error('expected a HostConnectError');
}

async function withFakeSsh(
  script: string | ((dir: string) => string),
  run: (ssh: string, dir: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-fake-ssh-'));
  const ssh = join(dir, 'fake-ssh.mjs');
  const children: { child: ChildProcess; closed: Promise<void> }[] = [];
  fakeSshChildren.set(ssh, children);
  try {
    writeFileSync(ssh, typeof script === 'function' ? script(dir) : script);
    await run(ssh, dir);
  } finally {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    await Promise.all(children.map(({ closed }) => closed));
    fakeSshChildren.delete(ssh);
    rmSync(dir, { recursive: true, force: true });
  }
}

function remoteKimiFixture(path: string, version: string, tag: string, logFile: string, protocol = HOST_PROTOCOL_VERSION, executable = true): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    [
      '#!/bin/sh',
      `printf '%s\\n' '__KIMI_ENSURE_DAEMON__{"protocol":${String(protocol)},"api_level":${String(HOST_API_LEVEL)},"version":"${version}"}'`,
      `case " $* " in *" --probe "*) printf '%s\\n' '${tag}' >> '${logFile}'; exit 0 ;; esac`,
      'while IFS= read -r line; do case "$line" in *"/close-idle"*) exit 0 ;; esac; done',
    ].join('\n'),
  );
  chmodSync(path, executable ? 0o755 : 0o644);
}

async function withShellDiscoveryHost(
  run: (ctx: {
    ssh: string;
    dir: string;
    home: string;
    pathKimi: string;
    binLog: string;
    env: NodeJS.ProcessEnv;
    commands: () => string[];
  }) => Promise<void>,
  shellInit = '',
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-discovery-host-'));
  const home = join(dir, 'home');
  const pathDir = join(dir, 'path bin');
  const binLog = join(dir, 'bin-log');
  const sshLog = join(dir, 'ssh-log');
  const slowSideEffect = join(dir, 'slow-subprocess');
  mkdirSync(pathDir, { recursive: true });
  const loginShell = join(dir, 'login-shell.sh');
  writeFileSync(loginShell, `#!/bin/sh\necho shell >> '${slowSideEffect}'\necho '/nonexistent/kimi'\n`);
  chmodSync(loginShell, 0o755);
  writeFileSync(join(pathDir, 'npm'), `#!/bin/sh\necho npm >> '${slowSideEffect}'\n`);
  chmodSync(join(pathDir, 'npm'), 0o755);
  await withFakeSsh(
    `
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const cmd = process.argv[process.argv.length - 1];
appendFileSync(${JSON.stringify(sshLog)}, JSON.stringify(cmd) + '\\n');
const child = spawn('/bin/sh', ['-c', ${JSON.stringify(shellInit)} + cmd], { stdio: 'inherit', env: process.env });
child.on('close', (code) => process.exit(code ?? 1));
`,
    async (ssh) => {
      const commands = (): string[] =>
        existsSync(sshLog)
          ? readFileSync(sshLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as string)
          : [];
      try {
        await run({
          ssh,
          dir,
          home,
          pathKimi: join(pathDir, 'kimi'),
          binLog,
          env: { ...process.env, HOME: home, PATH: `${pathDir}:${process.env['PATH'] ?? ''}`, SHELL: loginShell },
          commands,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
}

describe('host proxy path', () => {
  it('splits the host id from the upstream path and keeps the query', () => {
    expect(matchHostProxyPath('/api/v1/hosts/dev/proxy/api/v1/sessions?limit=1')).toEqual({
      hostId: 'dev',
      path: '/api/v1/sessions?limit=1',
    });
    expect(matchHostProxyPath('/api/v1/hosts/dev/proxy')).toEqual({ hostId: 'dev', path: '/' });
  });

  it('does not match control-plane routes', () => {
    expect(matchHostProxyPath('/api/v1/hosts')).toBeUndefined();
    expect(matchHostProxyPath('/api/v1/hosts/dev/projects')).toBeUndefined();
  });

  it('decodes the host id and rejects a malformed percent-encoding', () => {
    expect(matchHostProxyPath('/api/v1/hosts/dev%2Dbox/proxy')).toEqual({ hostId: 'dev-box', path: '/' });
    expect(matchHostProxyPath('/api/v1/hosts/%E0%A4%A/proxy')).toBeUndefined();
  });

  it('strips local credentials and browser identity on the way upstream', () => {
    expect(
      upstreamHeaders({
        authorization: 'Bearer local',
        origin: 'http://example.test',
        host: '127.0.0.1:58627',
        connection: 'keep-alive',
        'x-kimi-client-id': 'client',
      }),
    ).toEqual({
      host: '127.0.0.1',
      'x-kimi-client-id': 'client',
      'x-kimi-caller-client-kind': undefined,
    });
  });

  it('replaces a spoofed caller client kind with the proxy host client kind', () => {
    expect(
      upstreamHeaders(
        {
          'x-kimi-caller-client-kind': 'acp',
          'x-kimi-access-channel': 'rc',
        },
        'desktop',
      ),
    ).toEqual({
      host: '127.0.0.1',
      'x-kimi-access-channel': 'rc',
      'x-kimi-caller-client-kind': 'desktop',
    });
  });
});

describe('host configuration', () => {
  it('accepts an alias entry and rejects unknown fields or option-like hosts', () => {
    expect(hostsSectionSchema.safeParse({ dev: { host: 'dev-box', identityFile: '~/.ssh/key' } }).success).toBe(true);
    expect(hostsSectionSchema.safeParse({ dev: { host: 'dev-box', type: 'ssh' } }).success).toBe(false);
    expect(hostsSectionSchema.safeParse({ dev: { host: '-oProxyCommand=x' } }).success).toBe(false);
  });

  it('maps the wire entry to the config entry through one schema', () => {
    expect(hostWireSchema.parse({ host: 'dev-box', identity_file: '~/.ssh/key', remote_bin: 'kimi' })).toEqual({
      host: 'dev-box',
      identityFile: '~/.ssh/key',
      remoteBin: 'kimi',
    });
  });

  it('keeps host ids safe for URL path segments', () => {
    expect(hostIdSchema.safeParse('dev_box-1.example').success).toBe(true);
    expect(hostIdSchema.safeParse('a/b').success).toBe(false);
    expect(hostIdSchema.safeParse('').success).toBe(false);
  });
});

describe('ssh bootstrap', () => {
  it('quotes the remote binary while keeping home expansion', () => {
    expect(remoteBinCommand(undefined)).toBe(`"$HOME"/'.kimi-code/bin/kimi'`);
    expect(remoteBinCommand('kimi')).toBe('kimi');
    expect(remoteBinCommand('/opt/my kimi')).toBe(`'/opt/my kimi'`);
    expect(remoteKimiCommand('kimi', 'server ensure-daemon')).toBe('kimi server ensure-daemon');
  });

  it('builds PowerShell commands for Windows paths and the default kimi.exe', () => {
    for (const [remoteBin, expected] of [
      [undefined, `($env:USERPROFILE + '/.kimi-code/bin/kimi.exe')`],
      ['~/.kimi-code/bin/kimi', `($env:USERPROFILE + '/.kimi-code/bin/kimi.exe')`],
      ['~\\bin\\kimi.exe', `($env:USERPROFILE + '\\bin\\kimi.exe')`],
      ['kimi', `'kimi'`],
      ["C:\\Program Files\\it's ‘kimi’\\kimi.exe", `'C:\\Program Files\\it''s ‘‘kimi’’\\kimi.exe'`],
    ] as const) {
      const command = remoteKimiCommand(remoteBin, 'server ensure-daemon --probe', 'powershell');
      expect(command).toMatch(/^powershell -NoLogo -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/);
      const script = Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le');
      expect(script).toContain('exit 127');
      expect(script).toContain(`& ${expected} server ensure-daemon --probe`);
    }
  });

  it('requires Windows IPC support only for Windows remotes', () => {
    const marker = (windowsIpc: boolean | undefined): string =>
      `__KIMI_ENSURE_DAEMON__${JSON.stringify({ protocol: HOST_PROTOCOL_VERSION, api_level: HOST_API_LEVEL, version: '2.5.2', windows_ipc: windowsIpc })}\n`;
    for (const windowsIpc of [undefined, false]) {
      const error = thrown(() => checkBootstrapOutput(marker(windowsIpc), 'C:\\kimi.exe', 'windows'));
      expect(error.failure).toBe('executor_outdated');
      expect(error.remoteVersion).toBe('2.5.2');
    }
    expect(checkBootstrapOutput(marker(true), 'C:\\kimi.exe', 'windows')).toBe(true);
    expect(checkBootstrapOutput(marker(undefined))).toBe(true);
  });

  it('finds the marker line among shell startup noise', () => {
    const stdout = `welcome\n1.0.0\n__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.0.0"}\n`;
    expect(checkBootstrapOutput(stdout)).toBe(true);
    expect(checkBootstrapOutput('command output without a marker\n')).toBe(false);
  });

  it('reports a remote below the host protocol as outdated with its version', () => {
    const error = thrown(() =>
      checkBootstrapOutput('__KIMI_ENSURE_DAEMON__{"version":"0.40.0"}\n'),
    );
    expect(error.failure).toBe('executor_outdated');
    expect(error.remoteVersion).toBe('0.40.0');
    expect(error.message).toContain('kimi upgrade');
    expect(thrown(() => checkBootstrapOutput('0.40.0\n__KIMI_ENSURE_DAEMON__{"protocol":0}\n')).remoteVersion).toBe('0.40.0');
  });

  it('reports a remote below the host API level as outdated and accepts a newer one', () => {
    const marker = (apiLevel: number | undefined): string =>
      `__KIMI_ENSURE_DAEMON__${JSON.stringify({ protocol: HOST_PROTOCOL_VERSION, api_level: apiLevel, version: '2.5.2' })}\n`;
    for (const apiLevel of [undefined, HOST_API_LEVEL - 1]) {
      const error = thrown(() => checkBootstrapOutput(marker(apiLevel)));
      expect(error.failure).toBe('executor_outdated');
      expect(error.remoteVersion).toBe('2.5.2');
      expect(error.message).toContain('kimi upgrade');
    }
    expect(checkBootstrapOutput(marker(HOST_API_LEVEL + 1))).toBe(true);
  });

  it.each([
    ['version_mismatch_busy', 'remote_busy'],
    ['start_timeout', 'remote_start_failed'],
    ['lock_timeout', 'remote_start_failed'],
    ['something_new', 'unknown'],
  ] as const)('maps the ensure-daemon error %s to %s', (code, failure) => {
    const stdout = `__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"2.0.0","error":"${code}","message":"m"}\n`;
    const error = thrown(() => checkBootstrapOutput(stdout));
    expect(error.failure).toBe(failure);
    expect(error.remoteVersion).toBe('2.0.0');
  });

  it('accepts a probe with a supported protocol and API level', () => {
    expect(checkBootstrapOutput(`__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"2.0.0"}\n`)).toBe(true);
  });

  it('reports an older kimi without the probe as outdated with its version', () =>
    withFakeSsh(`
const commands = process.argv[process.argv.length - 1].split('; ');
for (const cmd of commands) {
  if (cmd.endsWith('--version')) console.log('0.40.0');
  else console.error("error: unknown option '--probe'");
}
if (process.exitCode === undefined) process.exitCode = 1;
`, async (ssh) => {
      const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
      const error = await bridge.probe().catch((error: unknown) => error);
      expect(error).toBeInstanceOf(HostConnectError);
      expect((error as HostConnectError).failure).toBe('executor_outdated');
      expect((error as HostConnectError).remoteVersion).toBe('0.40.0');
    }),
  );

  it('runs ensure-daemon and probe without a separate --version command', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(dir, 'cmds'))}, process.argv[process.argv.length - 1] + '\\n');
process.stdout.write('__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '1.2.3' }) + '\\n');
if (!process.argv.some((arg) => arg.includes('--probe'))) process.stdin.resume();
`,
      async (ssh, dir) => {
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi-test' }, { sshProgram: ssh });
        try {
          await bridge.probe();
          await bridge.connect();
          const cmds = readFileSync(join(dir, 'cmds'), 'utf8').trim().split('\n');
          expect(cmds).toEqual([
            expect.stringMatching(/^echo .*__KAP_OS__.*kimi-test server ensure-daemon --probe$/),
            expect.stringMatching(/^echo .*__KAP_OS__.*kimi-test server ensure-daemon$/),
          ]);
          expect(cmds.join(' ')).not.toContain('--version');
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it('looks up missing versions only when no compatible candidate was found', () =>
    withFakeSsh(`
const cmd = process.argv.at(-1);
if (cmd.endsWith('--version')) {
  if (cmd.includes('/opt/legacy/kimi')) console.log('2.10.0');
} else {
  console.log('__KAP_CAND__/opt/legacy/kimi');
  console.log("error: unknown option '--probe'");
  console.log('__KAP_END__1');
  console.log('__KAP_CAND__/opt/other/kimi');
  console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({
    protocol: process.argv.at(-2) === 'mixed' ? ${String(HOST_PROTOCOL_VERSION)} : 0,
    api_level: ${String(HOST_API_LEVEL)}, version: '2.9.0',
  }));
  console.log('__KAP_END__0');
}
`, async (ssh) => {
      const mixed = new SshKapBridge({ host: 'mixed' }, { sshProgram: ssh });
      const outdated = new SshKapBridge({ host: 'old' }, { sshProgram: ssh });
      try {
        await mixed.probe();
        expect(fakeSshChildren.get(ssh)).toHaveLength(1);

        await expect(outdated.probe()).rejects.toMatchObject({
          failure: 'executor_outdated',
          remoteVersion: '2.10.0',
          message: expect.stringContaining('/opt/legacy/kimi (2.10.0), /opt/other/kimi (2.9.0)'),
        });
        expect(fakeSshChildren.get(ssh)).toHaveLength(3);
      } finally {
        mixed.dispose();
        outdated.dispose();
      }
    }),
  );

  it('passes multiplexing options to ssh probes on POSIX hosts and omits them on Windows', () =>
    withFakeSsh('process.exitCode = 1;', async (ssh) => {
      const posixBridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, platform: 'darwin' });
      try {
        await posixBridge.probe().catch(() => {});
      } finally {
        posixBridge.dispose();
      }
      const posixArgs = fakeSshChildren.get(ssh)!.at(-1)!.child.spawnargs.slice(2);
      expect(posixArgs).toContain('ControlMaster=auto');
      expect(posixArgs).toContain('ControlPersist=60');
      expect(posixArgs).toContain('ClearAllForwardings=yes');
      expect(posixArgs).toContainEqual(expect.stringMatching(/^ControlPath=.*(kimi-ssh-mux|km)-\w+[\\/]cm-%C$/));

      const winBridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, platform: 'win32' });
      try {
        await winBridge.probe().catch(() => {});
      } finally {
        winBridge.dispose();
      }
      const winArgs = fakeSshChildren.get(ssh)!.at(-1)!.child.spawnargs.slice(2);
      expect(winArgs.some((arg) => arg.includes('ControlMaster') || arg.includes('ControlPath'))).toBe(false);
    }),
  );

  it('keeps multiplex ControlPath short enough for OpenSSH socket limits under long TMPDIR', () => {
    vi.stubEnv('TMPDIR', '/var/folders/ym/5rgmxr0d60lgw4409pzqs39m0000gn/T/');
    try {
      for (const platform of ['darwin', 'linux'] as const) {
        const args = sshMultiplexArgs({ platform });
        const controlPath = args.find((arg) => arg.startsWith('ControlPath='))?.slice('ControlPath='.length);
        expect(controlPath).toBeDefined();
        const expandedBytes = Buffer.byteLength(controlPath!.replace('%C', '0'.repeat(40)), 'utf8');
        const sunPathBytes = platform === 'darwin' ? 104 : 108;
        expect(expandedBytes + 17).toBeLessThan(sunPathBytes);
      }
      const shortTmpArgs = sshMultiplexArgs({ platform: 'darwin', directory: '/tmp' });
      expect(shortTmpArgs).toContain(`ControlPath=${join('/tmp', 'cm-%C')}`);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['ssh: Could not resolve hostname dev: Name or service not known', 255, 'host_not_found'],
    ['ssh: connect to host dev port 22: Connection refused', 255, 'connection_refused'],
    ['ssh: connect to host dev port 22: Operation timed out', 255, 'connect_timeout'],
    ['user@dev: Permission denied (publickey).', 255, 'authentication_failed'],
    ['Host key verification failed.', 255, 'host_key_changed'],
    ['bash: kimi: command not found', 127, 'executor_not_found'],
    ["powershell : The term 'kimi' is not recognized as the name of a cmdlet", 1, 'executor_not_found'],
    ["'kimi' is not recognized as an internal or external command", 9009, 'executor_not_found'],
    ["error: unknown command 'ensure-daemon'", 1, 'executor_outdated'],
    ['`kimi server` has been deprecated and no longer works.', 1, 'executor_outdated'],
    ["error: unknown command 'web'. See 'kimi --help'.", 1, 'executor_outdated'],
    ["error: too many arguments for 'web'. Expected 0 arguments but got 1.", 1, 'executor_outdated'],
    ["error: unknown option '--probe'", 1, 'executor_outdated'],
    ['something else', 1, 'unknown'],
  ] as const)('classifies %s', (stderr, code, failure) => {
    expect(classifySshFailure(stderr, code)).toBe(failure);
  });

  it('shows stdout when the SSH server merges stderr into stdout and exits 0 without a marker', () =>
    withFakeSsh(`
console.log('bash: /home/user/.kimi-code/bin/kimi: No such file or directory');
`, async (ssh) => {
      const probeBridge = new SshKapBridge({ host: 'dev', remoteBin: '/home/user/.kimi-code/bin/kimi' }, { sshProgram: ssh });
      const probeError = await probeBridge.probe().catch((error: unknown) => error);
      expect(probeError).toBeInstanceOf(HostConnectError);
      expect((probeError as HostConnectError).message).toBe('bash: /home/user/.kimi-code/bin/kimi: No such file or directory');

      const connectBridge = new SshKapBridge({ host: 'dev', remoteBin: '/home/user/.kimi-code/bin/kimi' }, { sshProgram: ssh });
      try {
        const connectError = await connectBridge.connect().catch((error: unknown) => error);
        expect(connectError).toBeInstanceOf(HostConnectError);
        expect((connectError as HostConnectError).message).toBe('bash: /home/user/.kimi-code/bin/kimi: No such file or directory');
      } finally {
        connectBridge.dispose();
      }
    }),
  );

  it('bounds stdout diagnostics and keeps the exit-code fallback when both streams are empty', () =>
    withFakeSsh(`
if (process.argv.some((arg) => arg.includes('--probe'))) process.stdout.write('x'.repeat(5000) + 'tail error line\\n');
`, async (ssh) => {
      const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
      const probeError = await bridge.probe().catch((error: unknown) => error);
      expect(probeError).toBeInstanceOf(HostConnectError);
      expect((probeError as HostConnectError).message).toHaveLength(2048);
      expect((probeError as HostConnectError).message.endsWith('tail error line')).toBe(true);

      const connectBridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
      try {
        const connectError = await connectBridge.connect().catch((error: unknown) => error);
        expect(connectError).toBeInstanceOf(HostConnectError);
        expect((connectError as HostConnectError).message).toBe('ssh exited with code 0');
      } finally {
        connectBridge.dispose();
      }
    }),
  );

  it.each(['\n', ''])('names the version of a host that is too old to connect to when its answer ends with %j', (ending) =>
    withFakeSsh(
      `process.stdout.write(${JSON.stringify(`__KIMI_ENSURE_DAEMON__${JSON.stringify({ protocol: HOST_PROTOCOL_VERSION - 1, api_level: HOST_API_LEVEL, version: '0.39.0' })}${ending}`)});`,
      async (ssh) => {
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          await expect(bridge.connect()).rejects.toMatchObject({ failure: 'executor_outdated', remoteVersion: '0.39.0' });
          expect(bridge).toMatchObject({ status: 'disconnected', failure: 'executor_outdated', remoteVersion: '0.39.0' });
          expect(bridge.session).toBeUndefined();
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it('says that the connection timed out when the host accepts it and then stays silent', () =>
    withFakeSsh('setInterval(() => {}, 2 ** 30);', async (ssh) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh });
      try {
        const answers = [bridge.connect(), bridge.probe()].map((attempt) => attempt.catch((error: unknown) => error));
        await vi.advanceTimersByTimeAsync(60_000);
        for (const answer of await Promise.all(answers)) {
          expect(answer).toMatchObject({ failure: 'connect_timeout', message: 'ssh timed out' });
        }
      } finally {
        bridge.dispose();
        vi.useRealTimers();
      }
    }),
  );

  it('names the ssh program that could not be started', async () => {
    const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: '/missing/ssh' });
    try {
      const failure = { failure: 'unknown', message: 'spawn /missing/ssh ENOENT' };
      await expect(bridge.probe()).rejects.toMatchObject(failure);
      await expect(bridge.connect()).rejects.toMatchObject(failure);
    } finally {
      bridge.dispose();
    }
  });

  it('kills a bootstrap ssh when disposed before it finishes', () =>
    withFakeSsh(
      (dir) => `
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(dir, 'pid'))}, String(process.pid));
setInterval(() => {}, 2 ** 30);
`,
      async (ssh, dir) => {
        const pidfile = join(dir, 'pid');
        const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh });
        const pending = bridge.connect();
        let pid = 0;
        await vi.waitFor(
          () => {
            pid = Number.parseInt(readFileSync(pidfile, 'utf8'), 10);
            expect(pid).toBeGreaterThan(0);
          },
          { timeout: 10_000, interval: 10 },
        );
        bridge.dispose();
        await expect(pending).rejects.toBeInstanceOf(HostConnectError);
        await Promise.all(fakeSshChildren.get(ssh)!.map(({ closed }) => closed));
        expect(() => process.kill(pid, 0)).toThrow();
      },
    ),
  );

  it('continues after an unmatched frame in the same stdout chunk as the marker', () =>
    withFakeSsh(
      `
import { createInterface } from 'node:readline';
process.stdout.write(${JSON.stringify(`__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}\n{"type":"http.res","id":"early","status":200,"headers":{},"body":"e30="}\n`)});
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  console.log(JSON.stringify({ type: 'http.res', id: frame.id, status: 200, headers: {}, body: 'e30=' }));
  break;
}
process.stdin.destroy();
`,
      async (ssh) => {
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          const session = await bridge.connect();
          const response = await session.request({ method: 'GET', path: '/healthz', headers: {} });
          expect(response.status).toBe(200);
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it('preserves UTF-8 bytes when the handshake splits a character', () =>
    withFakeSsh(
      `
const output = Buffer.from(${JSON.stringify(`__KIMI_ENSURE_DAEMON__${JSON.stringify({ protocol: HOST_PROTOCOL_VERSION, api_level: HOST_API_LEVEL, version: '版本1.2.3' })}\n`)});
const split = output.indexOf(Buffer.from('版本')) + 1;
process.stdout.write(output.subarray(0, split));
setImmediate(() => {
  process.stdout.write(output.subarray(split));
});
process.stdin.once('data', () => {
  process.stdout.write(JSON.stringify(${JSON.stringify({ type: 'ws.msg', id: '1', data: '你好' })}) + '\\n');
});
process.stdin.resume();
`,
      async (ssh) => {
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          const session = await bridge.connect();
          expect(session).toBeDefined();
          const message = new Promise<string>((resolve) => {
            session.openWebSocket('/api/v1/ws', {
              onMessage: resolve,
              onClose() {},
              onBackpressure() {},
            });
          });
          expect(await message).toBe('你好');
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it('multiplexes HTTP and WebSocket frames over ssh stdio and re-establishes after a clean idle exit', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
appendFileSync(${JSON.stringify(join(dir, 'count'))}, 'x\\n');
console.log('__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}');
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.type === 'http.req') {
    const body = Buffer.from(JSON.stringify({ ok: true })).toString('base64');
    console.log(JSON.stringify({ type: 'http.res', id: frame.id, status: 200, headers: { 'content-type': 'application/json' }, body }));
  } else if (frame.type === 'ws.open') {
    console.log(JSON.stringify({ type: 'ws.msg', id: frame.id, data: 'hello' }));
    break;
  }
}
process.stdin.destroy();
`,
      async (ssh, dir) => {
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          const session = await bridge.connect();
          expect(bridge.status).toBe('ready');
          expect(bridge.remoteVersion).toBeUndefined();
          const res = await session.request({ method: 'GET', path: '/api/v1/healthz', headers: {} });
          expect(res.status).toBe(200);
          expect(JSON.parse(res.body.toString('utf8'))).toEqual({ ok: true });

          const messages: string[] = [];
          await new Promise<void>((resolve) => {
            session.openWebSocket('/api/v1/ws', {
              onMessage: (data) => messages.push(data),
              onClose: () => {
                resolve();
              },
              onBackpressure() {},
            });
          });
          expect(messages).toEqual(['hello']);
          await vi.waitFor(() => {
            expect(bridge.session).toBeUndefined();
            expect(bridge.status).toBe('ready');
          });
          const reconnected = await bridge.connect();
          expect(reconnected).toBeDefined();
          expect(readFileSync(join(dir, 'count'), 'utf8').trim().split('\n').length).toBeGreaterThanOrEqual(2);
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it('keeps retrying with backoff after an abnormal exit until the host is reachable again', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync, readFileSync } from 'node:fs';
const count = ${JSON.stringify(join(dir, 'count'))};
appendFileSync(count, 'x\\n');
const attempt = readFileSync(count, 'utf8').trim().split('\\n').length;
if (attempt === 2) {
  console.error('ssh: connect to host dev port 22: Connection refused');
  process.exitCode = 255;
} else {
  console.log('__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}');
  if (attempt === 1) process.exitCode = 1;
  else process.stdin.resume();
}
`,
      async (ssh, dir) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        const attempts = () => readFileSync(join(dir, 'count'), 'utf8').trim().split('\n');
        try {
          await bridge.connect();
          await vi.waitFor(
            () => {
              expect(attempts()).toHaveLength(1);
              expect(bridge.session).toBeUndefined();
            },
            { timeout: 10_000, interval: 10 },
          );
          await vi.advanceTimersByTimeAsync(1_000);
          await vi.waitFor(
            () => {
              expect(attempts()).toHaveLength(2);
              expect(bridge.failure).toBe('connection_refused');
            },
            { timeout: 10_000, interval: 10 },
          );
          await vi.advanceTimersByTimeAsync(2_000);
          await vi.waitFor(
            () => {
              expect(attempts()).toHaveLength(3);
              expect(bridge.session).toBeDefined();
              expect(bridge.status).toBe('ready');
            },
            { timeout: 10_000, interval: 10 },
          );
        } finally {
          bridge.dispose();
          vi.useRealTimers();
        }
      },
    ),
  15_000);

  it('keeps retrying in the background after an initial or explicit connect fails', () =>
    withFakeSsh(
      (dir) => `
import { existsSync } from 'node:fs';
if (existsSync(${JSON.stringify(join(dir, 'down'))})) {
  console.error('ssh: connect to host dev port 22: Connection refused');
  process.exitCode = 255;
} else {
  console.log('__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}');
  process.stdin.resume();
}
`,
      async (ssh, dir) => {
        const down = join(dir, 'down');
        writeFileSync(down, '');
        const states: { status: string; failure?: string; error?: string }[] = [];
        let refused: string | undefined;
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, {
          sshProgram: ssh,
          onChange: () => {
            states.push({ status: bridge.status, failure: bridge.failure, error: bridge.error });
            if (bridge.failure === 'connection_refused') refused = bridge.error;
          },
        });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          bridge.start();
          await vi.waitFor(
            () => {
              expect(states).toContainEqual({ status: 'disconnected', failure: 'connection_refused', error: refused });
            },
            { timeout: 3_000, interval: 10 },
          );
          await expect(bridge.connect()).rejects.toBeInstanceOf(HostConnectError);
          rmSync(down);
          await vi.advanceTimersByTimeAsync(1_000);
          await vi.waitFor(
            () => {
              expect(states).toContainEqual({ status: 'connecting', failure: 'connection_refused', error: refused });
              expect(bridge.status).toBe('ready');
              expect(bridge.session).toBeDefined();
            },
            { timeout: 5_000, interval: 10 },
          );
        } finally {
          bridge.dispose();
          vi.useRealTimers();
        }
      },
    ),
  10_000);

  it('keeps retrying after a transient DNS lookup failure on startup or during reconnect', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync, readFileSync } from 'node:fs';
const count = ${JSON.stringify(join(dir, 'count'))};
appendFileSync(count, 'x\\n');
const attempt = readFileSync(count, 'utf8').trim().split('\\n').length;
if (attempt === 1 || attempt === 3) {
  console.error('ssh: Could not resolve hostname dev: nodename nor servname provided, or not known');
  process.exitCode = 255;
} else {
  console.log('__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}');
  if (attempt === 2) process.exitCode = 1;
  else process.stdin.resume();
}
`,
      async (ssh, dir) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const states: string[] = [];
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh, onChange: () => states.push(bridge.status) });
        const attempts = () => readFileSync(join(dir, 'count'), 'utf8').trim().split('\n');
        try {
          bridge.start();
          await vi.waitFor(
            () => {
              expect(attempts()).toHaveLength(1);
              expect(bridge.failure).toBe('host_not_found');
            },
            { timeout: 15_000, interval: 10 },
          );
          await vi.advanceTimersByTimeAsync(1_000);
          await vi.waitFor(
            () => {
              expect(attempts()).toHaveLength(2);
              expect(states).toContain('ready');
              expect(bridge.session).toBeUndefined();
              expect(bridge.status).toBe('connecting');
            },
            { timeout: 15_000, interval: 10 },
          );
          await vi.advanceTimersByTimeAsync(1_000);
          await vi.waitFor(
            () => {
              expect(attempts()).toHaveLength(3);
              expect(bridge.failure).toBe('host_not_found');
              expect(bridge.status).toBe('disconnected');
            },
            { timeout: 15_000, interval: 10 },
          );
          await vi.advanceTimersByTimeAsync(2_000);
          await vi.waitFor(
            () => {
              expect(attempts()).toHaveLength(4);
              expect(bridge.session).toBeDefined();
              expect(bridge.status).toBe('ready');
            },
            { timeout: 15_000, interval: 10 },
          );
        } finally {
          bridge.dispose();
          vi.useRealTimers();
        }
      },
    ),
  20_000);

  it('retries a daemon timeout but waits for manual reconnect after IPC authentication fails', () =>
    withFakeSsh((dir) => `
import { appendFileSync, readFileSync } from 'node:fs';
const attempts = ${JSON.stringify(join(dir, 'attempts'))};
appendFileSync(attempts, 'x');
const error = ['start_timeout', 'ipc_auth_failed'][readFileSync(attempts).length - 1];
console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({
  protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, windows_ipc: true, error,
}));
if (!error) process.stdin.resume();
`, async (ssh) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const bridge = new SshKapBridge({ host: 'win', remoteBin: 'C:/kimi.exe' }, { sshProgram: ssh });
      try {
        await expect(bridge.connect()).rejects.toMatchObject({ failure: 'remote_start_failed' });
        await vi.advanceTimersByTimeAsync(1_000);
        await vi.waitFor(() => expect(bridge.failure).toBe('remote_ipc_auth_failed'), { timeout: 5_000, interval: 10 });
        await vi.advanceTimersByTimeAsync(60_000);
        bridge.recover();
        expect(fakeSshChildren.get(ssh)).toHaveLength(2);
        await bridge.connect();
        expect(bridge.status).toBe('ready');
      } finally {
        bridge.dispose();
        vi.useRealTimers();
      }
    }),
  );

  it('does not retry a first connection that failed authentication', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(dir, 'count'))}, 'x\\n');
console.error('dev: Permission denied (publickey).');
process.exitCode = 255;
`,
      async (ssh, dir) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          bridge.start();
          await vi.waitFor(() => {
            expect(bridge.failure).toBe('authentication_failed');
          }, { timeout: 5_000, interval: 10 });
          expect(vi.getTimerCount()).toBe(0);
          await vi.advanceTimersByTimeAsync(10_000);
          expect(readFileSync(join(dir, 'count'), 'utf8').trim().split('\n')).toHaveLength(1);
        } finally {
          bridge.dispose();
          vi.useRealTimers();
        }
      },
    ),
  10_000);

  it('probes active sessions on recover, replaces stalled ones, and leaves idle-exited ones dormant', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
if (process.argv.includes('-O')) {
  appendFileSync(${JSON.stringify(join(dir, 'exit'))}, process.argv.slice(2).join(' ') + '\\n');
  process.exit(0);
}
appendFileSync(${JSON.stringify(join(dir, 'count'))}, 'x\\n');
console.log('__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}');
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.path === '/idle-exit') break;
  if (frame.type === 'http.req') {
    if (existsSync(${JSON.stringify(join(dir, 'stall'))})) {
      writeFileSync(${JSON.stringify(join(dir, 'stalled'))}, frame.path);
      continue;
    }
    const body = Buffer.from(JSON.stringify({ ok: true })).toString('base64');
    console.log(JSON.stringify({ type: 'http.res', id: frame.id, status: 200, headers: {}, body }));
  }
}
process.stdin.destroy();
`,
      async (ssh, dir) => {
        const stall = join(dir, 'stall');
        const exitLog = join(dir, 'exit');
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh, platform: 'darwin' });
        try {
          const initial = await bridge.connect();
          bridge.recover();
          await vi.waitFor(async () => {
            const res = await initial.request({ method: 'GET', path: '/api/v1/healthz', headers: {} });
            expect(res.status).toBe(200);
          });
          expect(bridge.session).toBe(initial);
          expect(existsSync(exitLog)).toBe(false);
          expect(readFileSync(join(dir, 'count'), 'utf8').trim().split('\n')).toHaveLength(1);

          writeFileSync(stall, '');
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          try {
            bridge.probeHealth();
            await vi.waitFor(() => expect(readFileSync(join(dir, 'stalled'), 'utf8')).toBe('/api/v1/healthz'));
            rmSync(stall);
            await vi.advanceTimersByTimeAsync(3_000);
          } finally {
            vi.useRealTimers();
          }

          await vi.waitFor(
            () => {
              expect(readFileSync(join(dir, 'count'), 'utf8').trim().split('\n')).toHaveLength(2);
              expect(bridge.session).toBeDefined();
              expect(bridge.session).not.toBe(initial);
              expect(bridge.status).toBe('ready');
            },
            { timeout: 10_000, interval: 10 },
          );
          const exitArgs = readFileSync(exitLog, 'utf8').trim().split('\n');
          expect(exitArgs).toHaveLength(1);
          expect(exitArgs[0]).toMatch(/ControlPath=.+ -O exit dev$/);

          await bridge.session!.request({ method: 'GET', path: '/idle-exit', headers: {} }).catch(() => {});
          await vi.waitFor(() => {
            expect(bridge.session).toBeUndefined();
            expect(bridge.status).toBe('ready');
          });
          bridge.recover();
          expect(bridge.status).toBe('ready');
          expect(readFileSync(join(dir, 'count'), 'utf8').trim().split('\n')).toHaveLength(2);
        } finally {
          bridge.dispose();
        }
      },
    ),
  15_000);

  it('wakes recoverable disconnected bridges on recover while skipping non-recoverable failures', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(dir, 'count'))}, 'x\\n');
const mode = readFileSync(${JSON.stringify(join(dir, 'mode'))}, 'utf8');
if (mode === 'auth') {
  console.error('dev: Permission denied (publickey).');
  process.exitCode = 255;
} else if (mode === 'hostkey') {
  console.error('Host key verification failed.');
  process.exitCode = 255;
} else {
  console.log('__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}');
  process.stdin.resume();
}
`,
      async (ssh, dir) => {
        const mode = join(dir, 'mode');
        writeFileSync(mode, 'auth');
        const authBridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          authBridge.start();
          await vi.waitFor(() => expect(authBridge.failure).toBe('authentication_failed'), { timeout: 10_000, interval: 10 });
          writeFileSync(mode, 'ok');
          authBridge.recover();
          await vi.waitFor(
            () => {
              expect(authBridge.status).toBe('ready');
              expect(authBridge.session).toBeDefined();
            },
            { timeout: 10_000, interval: 10 },
          );
        } finally {
          authBridge.dispose();
        }

        writeFileSync(mode, 'hostkey');
        const keyBridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          keyBridge.start();
          await vi.waitFor(() => expect(keyBridge.failure).toBe('host_key_changed'), { timeout: 10_000, interval: 10 });
          const before = readFileSync(join(dir, 'count'), 'utf8').trim().split('\n').length;
          writeFileSync(mode, 'ok');
          keyBridge.recover();
          expect(keyBridge.status).toBe('disconnected');
          expect(readFileSync(join(dir, 'count'), 'utf8').trim().split('\n')).toHaveLength(before);
        } finally {
          keyBridge.dispose();
        }
      },
    ),
  15_000);

  it('uses an explicit remoteBin without discovery and includes its path in outdated errors', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync } from 'node:fs';
const cmd = process.argv[process.argv.length - 1];
appendFileSync(${JSON.stringify(join(dir, 'log'))}, JSON.stringify(cmd) + '\\n');
process.stdout.write('__KIMI_ENSURE_DAEMON__${JSON.stringify({ protocol: HOST_PROTOCOL_VERSION - 1, api_level: HOST_API_LEVEL, version: '2.2.0' })}\\n');
`,
      async (ssh, dir) => {
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: '/opt/custom kimi/bin/kimi' }, { sshProgram: ssh });
        try {
          for (const error of [
            await bridge.connect().catch((caught: unknown) => caught),
            await bridge.probe().catch((caught: unknown) => caught),
          ]) {
            expect(error).toMatchObject({ failure: 'executor_outdated', remoteVersion: '2.2.0' });
            expect((error as Error).message).toContain('/opt/custom kimi/bin/kimi');
          }
          const cmds = readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string);
          expect(cmds).toEqual([
            `'/opt/custom kimi/bin/kimi' server ensure-daemon`,
            `'/opt/custom kimi/bin/kimi' server ensure-daemon --probe`,
          ]);
          expect(thrown(() => checkBootstrapOutput('__KIMI_ENSURE_DAEMON__{"version":"0.40.0"}\n', '/opt/x/kimi')).message).toContain('/opt/x/kimi');
          expect(thrown(() => checkBootstrapOutput('__KIMI_ENSURE_DAEMON__{"version":"0.40.0"}\n')).message).toBe(
            'kimi 0.40.0 on this host is too old for this app; run `kimi upgrade` on the host',
          );
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it.skipIf(process.platform === 'win32')('discovers and probes all candidates in one ssh round trip, skips non-executables, and caches the choice', () =>
    withShellDiscoveryHost(async ({ ssh, dir, home, pathKimi, binLog, env, commands }) => {
      const defaultBin = join(home, '.kimi-code/bin/kimi');
      const skippedBin = join(home, '.local/bin/kimi');
      remoteKimiFixture(defaultBin, '2.4.0', 'default', binLog, HOST_PROTOCOL_VERSION - 1);
      remoteKimiFixture(pathKimi, '2.6.0', 'cmd-v', binLog);
      remoteKimiFixture(skippedBin, '2.6.0', 'non-executable', binLog, HOST_PROTOCOL_VERSION, false);
      mkdirSync(dirname(join(home, '.bun/bin/kimi')), { recursive: true });
      writeFileSync(join(home, '.bun/bin/kimi'), '#!/nonexistent/kimi-interp\n');
      chmodSync(join(home, '.bun/bin/kimi'), 0o755);
      remoteKimiFixture(join(home, '.local/share/pnpm/kimi'), '2.5.0', 'pnpm', binLog);
      remoteKimiFixture(join(home, 'Library/pnpm/kimi'), '2.5.0', 'mac-pnpm', binLog);

      const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, env });
      try {
        const session = await bridge.connect();
        expect(bridge.status).toBe('ready');
        expect(commands().filter((cmd) => cmd.includes('__KAP_CAND__'))).toHaveLength(1);
        expect(commands().filter((cmd) => !cmd.includes('__KAP_CAND__'))).toEqual([`${remoteBinCommand(pathKimi)} server ensure-daemon`]);
        expect(readFileSync(binLog, 'utf8').trim().split('\n')).toEqual(['default', 'cmd-v', 'pnpm', 'mac-pnpm']);
        expect(existsSync(join(dir, 'slow-subprocess'))).toBe(false);

        void session.request({ method: 'GET', path: '/close-idle', headers: {} }).catch(() => {});
        await vi.waitFor(() => expect(bridge.session).toBeUndefined());
        await bridge.connect();
        expect(commands().filter((cmd) => cmd.includes('__KAP_CAND__'))).toHaveLength(1);
        expect(commands().at(-1)).toBe(`${remoteBinCommand(pathKimi)} server ensure-daemon`);
      } finally {
        bridge.dispose();
      }
    }),
  );

  it.skipIf(process.platform === 'win32')('keeps looking when a candidate reports Permission denied after SSH succeeds', () =>
    withShellDiscoveryHost(async ({ ssh, home, pathKimi, binLog, env, commands }) => {
      const brokenBin = join(home, '.kimi-code/bin/kimi');
      mkdirSync(dirname(brokenBin), { recursive: true });
      writeFileSync(brokenBin, "#!/bin/sh\necho 'Permission denied' >&2\nexit 1\n", { mode: 0o755 });
      remoteKimiFixture(pathKimi, '2.6.0', 'cmd-v', binLog);

      const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, env });
      try {
        await bridge.probe();
        await bridge.connect();
        expect(commands().at(-1)).toBe(`${remoteBinCommand(pathKimi)} server ensure-daemon`);
      } finally {
        bridge.dispose();
      }
    }),
  );

  it.skipIf(process.platform === 'win32').each([undefined, 'kimi'])(
    'probes with nounset and no OSTYPE when remoteBin is %s',
    (remoteBin) => withShellDiscoveryHost(async ({ ssh, pathKimi, binLog, env }) => {
      remoteKimiFixture(pathKimi, '2.6.0', 'cmd-v', binLog);
      const bridge = new SshKapBridge({ host: 'dev', remoteBin }, { sshProgram: ssh, env });
      try {
        await bridge.probe();
        expect(readFileSync(binLog, 'utf8').trim()).toBe('cmd-v');
      } finally {
        bridge.dispose();
      }
    }, 'unset OSTYPE; set -u; '),
  );

  it.skipIf(process.platform === 'win32')('reports executor_outdated with every probed path and highest semver in a single ssh call', () =>
    withShellDiscoveryHost(async ({ ssh, home, pathKimi, binLog, env, commands }) => {
      const defaultBin = join(home, '.kimi-code/bin/kimi');
      remoteKimiFixture(defaultBin, '2.4.0', 'default', binLog, HOST_PROTOCOL_VERSION - 1);
      remoteKimiFixture(pathKimi, '2.10.0', 'cmd-v', binLog, HOST_PROTOCOL_VERSION - 1);
      remoteKimiFixture(join(home, '.local/bin/kimi'), '2.9.0', 'local', binLog, HOST_PROTOCOL_VERSION - 1);

      const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, env });
      try {
        const error = await bridge.connect().catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(HostConnectError);
        expect(error).toMatchObject({ failure: 'executor_outdated', remoteVersion: '2.10.0' });
        const message = (error as Error).message;
        for (const part of [defaultBin, '2.4.0', pathKimi, '2.10.0', '2.9.0', 'upgrade', 'remote_bin']) expect(message).toContain(part);
        expect(message.length).toBeLessThanOrEqual(1024);
        expect(bridge).toMatchObject({ status: 'disconnected', failure: 'executor_outdated', remoteVersion: '2.10.0' });
        expect(commands()).toHaveLength(1);
        expect(commands()[0]).toContain('__KAP_CAND__');
      } finally {
        bridge.dispose();
      }
    }),
  );

  it.skipIf(process.platform === 'win32')('reports executor_not_found with remote_bin guidance when no candidate is executable', () =>
    withShellDiscoveryHost(async ({ ssh, home, env, commands }) => {
      remoteKimiFixture(join(home, '.kimi-code/bin/kimi'), '2.6.0', 'default', join(home, 'ran'), HOST_PROTOCOL_VERSION, false);
      const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, env });
      try {
        const error = await bridge.probe().catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(HostConnectError);
        expect((error as HostConnectError).failure).toBe('executor_not_found');
        for (const part of ['~/.kimi-code/bin/kimi', 'command -v kimi', 'remote_bin']) expect((error as Error).message).toContain(part);
        expect(commands()).toHaveLength(1);
      } finally {
        bridge.dispose();
      }
    }),
  );

  it.each([
    ['ssh: connect to host dev port 22: Connection refused', 'connection_refused'],
    ['Permission denied (publickey).', 'authentication_failed'],
    ['ssh: Could not resolve hostname dev: Name or service not known', 'host_not_found'],
    ['Host key verification failed.', 'host_key_changed'],
  ] as const)('propagates ssh transport failure %s without swallowing it as missing binary', (stderr, failure) =>
    withFakeSsh(
      (dir) => `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(dir, 'count'))}, 'x\\n');
console.error(${JSON.stringify(stderr)});
process.exitCode = 255;
`,
      async (ssh, dir) => {
        const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh });
        try {
          expect(await bridge.probe().catch((caught: unknown) => caught)).toMatchObject({ failure });
          expect(await bridge.connect().catch((caught: unknown) => caught)).toMatchObject({ failure });
          expect(readFileSync(join(dir, 'count'), 'utf8').trim().split('\n')).toHaveLength(2);
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it.skipIf(process.platform === 'win32')('rediscovers once and connects to a new path when the cached binary disappears', () =>
    withShellDiscoveryHost(async ({ home, binLog, ssh, env, commands }) => {
      const cachedBin = join(home, '.local/bin/kimi');
      const nextBin = join(home, '.kimi-code/bin/kimi');
      remoteKimiFixture(cachedBin, '2.6.0', 'v1', binLog);
      const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, env });
      try {
        const first = await bridge.connect();
        expect(bridge.status).toBe('ready');
        void first.request({ method: 'GET', path: '/close-idle', headers: {} }).catch(() => {});
        await vi.waitFor(() => expect(bridge.session).toBeUndefined());

        rmSync(cachedBin);
        remoteKimiFixture(nextBin, '2.6.0', 'v2', binLog);
        const before = commands().length;
        const second = await bridge.connect();
        expect(second).toBeDefined();
        expect(bridge.status).toBe('ready');
        const retry = commands().slice(before);
        expect(retry).toHaveLength(3);
        expect(retry[0]).toBe(`${remoteBinCommand(cachedBin)} server ensure-daemon`);
        expect(retry[1]).toContain('__KAP_CAND__');
        expect(retry[2]).toBe(`${remoteBinCommand(nextBin)} server ensure-daemon`);
      } finally {
        bridge.dispose();
      }
    }),
  );

  it.skipIf(process.platform === 'win32')('lists only genuinely outdated binaries when another candidate crashes without a marker', () =>
    withShellDiscoveryHost(async ({ ssh, home, pathKimi, binLog, env, commands }) => {
      const crashBin = join(home, '.kimi-code/bin/kimi');
      mkdirSync(dirname(crashBin), { recursive: true });
      writeFileSync(crashBin, ['#!/bin/sh', "echo 'garbage crash output'", 'exit 139', ''].join('\n'));
      chmodSync(crashBin, 0o755);
      remoteKimiFixture(pathKimi, '2.4.0', 'cmd-v', binLog, HOST_PROTOCOL_VERSION - 1);

      const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, env });
      try {
        const error = await bridge.connect().catch((caught: unknown) => caught);
        expect(error).toMatchObject({ failure: 'executor_outdated', remoteVersion: '2.4.0' });
        const message = (error as Error).message;
        expect(message).toContain(pathKimi);
        expect(message).toContain('2.4.0');
        expect(message).not.toContain(crashBin);
        expect(commands()).toHaveLength(1);
      } finally {
        bridge.dispose();
      }
    }),
  );

  it.skipIf(process.platform === 'win32')('does not report a lone crashing binary without a marker as executor_outdated', () =>
    withShellDiscoveryHost(async ({ ssh, home, env, commands }) => {
      for (const exitCode of [1, 139]) {
        const crashBin = join(home, '.kimi-code/bin/kimi');
        mkdirSync(dirname(crashBin), { recursive: true });
        writeFileSync(crashBin, ['#!/bin/sh', "echo 'garbage crash output'", `exit ${String(exitCode)}`, ''].join('\n'));
        chmodSync(crashBin, 0o755);
        const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, env });
        try {
          const error = await bridge.probe().catch((caught: unknown) => caught);
          expect(error).toBeInstanceOf(HostConnectError);
          expect((error as HostConnectError).failure).not.toBe('executor_outdated');
          expect(commands().filter((cmd) => cmd.includes('--version'))).toEqual([]);
        } finally {
          bridge.dispose();
        }
      }
    }),
  );

  it.skipIf(process.platform === 'win32')('reuses the fresh discovery probe once and actively probes on subsequent calls', () =>
    withShellDiscoveryHost(async ({ ssh, home, pathKimi, binLog, env, commands }) => {
      const defaultBin = join(home, '.kimi-code/bin/kimi');
      remoteKimiFixture(defaultBin, '2.6.0', 'default', binLog);
      const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh, env });
      try {
        await bridge.probe();
        expect(commands()).toHaveLength(1);
        expect(commands()[0]).toContain('__KAP_CAND__');
        expect(readFileSync(binLog, 'utf8').trim().split('\n')).toEqual(['default']);

        await bridge.probe();
        expect(commands()).toHaveLength(2);
        expect(commands()[1]).toBe(`${remoteBinCommand(defaultBin)} server ensure-daemon --probe`);
        expect(readFileSync(binLog, 'utf8').trim().split('\n')).toEqual(['default', 'default']);
      } finally {
        bridge.dispose();
      }

      remoteKimiFixture(pathKimi, '2.6.0', 'explicit', binLog);
      const explicit = new SshKapBridge({ host: 'dev', remoteBin: pathKimi }, { sshProgram: ssh, env });
      try {
        await explicit.probe();
        expect(commands()).toHaveLength(3);
        expect(commands()[2]).toBe(`${remoteBinCommand(pathKimi)} server ensure-daemon --probe`);
      } finally {
        explicit.dispose();
      }
    }),
  );

  it('keeps space-colliding candidate strings distinct and lists each probed path once', () =>
    withFakeSsh(
      `
const block = (bin, version, protocol) => [
  '__KAP_CAND__' + bin,
  '__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol, api_level: ${String(HOST_API_LEVEL)}, version }),
  '__KAP_END__0',
].join('\\n');
process.stdout.write([
  block('/opt/my kimi', '2.1.0', ${String(HOST_PROTOCOL_VERSION - 1)}),
  block('kimi', '2.2.0', ${String(HOST_PROTOCOL_VERSION - 1)}),
  block('/opt/my kimi', '2.1.0', ${String(HOST_PROTOCOL_VERSION - 1)}),
].join('\\n') + '\\n');
`,
      async (ssh) => {
        const bridge = new SshKapBridge({ host: 'dev' }, { sshProgram: ssh });
        try {
          const error = await bridge.probe().catch((caught: unknown) => caught);
          expect(error).toMatchObject({ failure: 'executor_outdated', remoteVersion: '2.2.0' });
          const message = (error as Error).message;
          expect(message).toContain('/opt/my kimi (2.1.0)');
          expect(message).toContain('kimi (2.2.0)');
          expect(message.split('/opt/my kimi (').length - 1).toBe(1);
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it.each(['probe', 'connect'] as const)('does not try PowerShell after an ordinary POSIX %s failure', (operation) =>
    withFakeSsh("console.error('initialization failed'); process.exitCode = 1;", async (ssh) => {
      const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
      try {
        await expect(bridge[operation]()).rejects.toMatchObject({ failure: 'unknown', message: 'initialization failed' });
        expect(fakeSshChildren.get(ssh)).toHaveLength(1);
      } finally {
        bridge.dispose();
      }
    }),
  );

  it.each([
    ['posix', 'executor_not_found', 1],
    ['windows', 'executor_not_found_windows', 2],
  ] as const)('does not repeat a fresh discovery miss on %s during connect', (host, failure, attempts) =>
    withFakeSsh(`
const cmd = process.argv.at(-1);
if (cmd.startsWith('powershell ')) console.log('__KAP_WIN__');
else if (process.argv.at(-2) === 'windows') console.log('__KAP_OS__%OS% msys /c/Users/alice');
else console.log('__KAP_OS__%OS% linux-gnu /home/alice');
`, async (ssh) => {
      const bridge = new SshKapBridge({ host }, { sshProgram: ssh });
      try {
        await expect(bridge.connect()).rejects.toMatchObject({ failure });
        expect(fakeSshChildren.get(ssh)).toHaveLength(attempts);
      } finally {
        bridge.dispose();
      }
    }),
  );

  it('uses the shell that successfully probed a Git Bash .exe path for the session', () =>
    withFakeSsh(`
const cmd = process.argv.at(-1);
const marker = '__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, windows_ipc: true });
if (cmd.includes('for p in ')) {
  console.log('__KAP_CAND__/c/bin/kimi.exe');
  console.log(marker);
  console.log('__KAP_END__0');
  console.log('__KAP_OS__%OS% msys /c/Users/alice');
} else if (cmd === "'/c/bin/kimi.exe' server ensure-daemon") {
  console.log(marker);
  process.stdin.resume();
} else process.exitCode = 127;
`, async (ssh) => {
      const bridge = new SshKapBridge({ host: 'git-bash' }, { sshProgram: ssh });
      try {
        await bridge.probe();
        await bridge.connect();
        expect(fakeSshChildren.get(ssh)).toHaveLength(2);
      } finally {
        bridge.dispose();
      }
    }),
  );

  it('does not apply a cached Windows discovery to an explicit POSIX binary', () =>
    withFakeSsh(`
const cmd = process.argv.at(-1);
if (cmd.includes('for p in ')) console.log('__KAP_OS__%OS% msys /c/Users/alice');
else if (cmd.startsWith('powershell ')) console.log('__KAP_WIN__');
else console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)} }));
`, async (ssh) => {
      const initial = new SshKapBridge({ host: 'alias' }, { sshProgram: ssh });
      await expect(initial.probe()).rejects.toMatchObject({ failure: 'executor_not_found_windows' });
      initial.dispose();
      for (const remoteBin of ['kimi', '/opt/kimi.exe']) {
        const bridge = new SshKapBridge({ host: 'alias', remoteBin }, { sshProgram: ssh });
        await expect(bridge.probe()).resolves.toBeUndefined();
        bridge.dispose();
      }
    }),
  );

  it.each([
    ['probe', '"__KAP_OS__Windows_NT $OSTYPE $HOME"'],
    ['connect', '__KAP_OS__%OS%  C:\\Users\\alice'],
  ] as const)('rejects a pre-IPC Windows CLI on PATH during %s', (operation, platform) =>
    withFakeSsh(`
console.log(${JSON.stringify(platform)});
console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '2.11.1' }));
`, async (ssh) => {
      const bridge = new SshKapBridge({ host: 'win', remoteBin: 'kimi' }, { sshProgram: ssh });
      try {
        await expect(bridge[operation]()).rejects.toMatchObject({ failure: 'executor_outdated', remoteVersion: '2.11.1' });
      } finally {
        bridge.dispose();
      }
    }),
  );

  it('falls back to Windows PowerShell discovery when POSIX discovery fails, caches the Windows platform, and reports executor_not_found_windows when missing', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const cmd = process.argv[process.argv.length - 1];
const host = process.argv[process.argv.length - 2];
appendFileSync(${JSON.stringify(join(dir, 'cmds'))}, JSON.stringify(cmd) + '\\n');
const mode = existsSync(${JSON.stringify(join(dir, 'mode'))}) ? readFileSync(${JSON.stringify(join(dir, 'mode'))}, 'utf8').trim() : 'ok';
if (cmd.includes('for p in ')) {
  if (host === 'win-gitbash' || host === 'win-ok') {
    console.log('__KAP_OS__%OS% msys /c/Users/alice');
    if (host === 'win-ok') {
      console.log('__KAP_CAND__/usr/bin/kimi');
      console.log("error: unknown option '--probe'");
      console.log('__KAP_END__1');
    }
  } else {
    console.error('p was unexpected at this time.');
    process.exitCode = 1;
  }
} else if (cmd.startsWith('powershell -NoLogo ')) {
  const script = Buffer.from(cmd.split(' ').at(-1), 'base64').toString('utf16le');
  if (script.includes('__KAP_WIN__')) {
    console.log('__KAP_WIN__');
    if (mode !== 'missing') {
      const marker = mode === 'old'
        ? { protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '2.4.0' }
        : { protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '2.6.0', windows_ipc: true };
      console.log('__KAP_CAND__C:\\\\Users\\\\alice\\\\.kimi-code\\\\bin\\\\kimi.exe');
      console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify(marker));
      console.log('__KAP_END__0');
    }
  } else if (script.includes('server ensure-daemon')) {
    console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '2.6.0', windows_ipc: true }));
    if (!script.includes('--probe')) {
      process.stdin.on('data', () => {
        process.stdout.write('{"type":"http.res","id":"1","status":200,"headers":{},"body":"e30="}\\n');
      });
      process.stdin.resume();
    }
  } else {
    process.exitCode = 1;
  }
} else {
  process.exitCode = 1;
}
`,
      async (ssh, dir) => {
        const readCmds = (): string[] =>
          readFileSync(join(dir, 'cmds'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as string);

        writeFileSync(join(dir, 'mode'), 'missing');
        const missingBridge = new SshKapBridge({ host: 'win-missing' }, { sshProgram: ssh });
        try {
          await expect(missingBridge.probe()).rejects.toMatchObject({ failure: 'executor_not_found_windows' });
        } finally {
          missingBridge.dispose();
        }

        const gitBashMissing = new SshKapBridge({ host: 'win-gitbash' }, { sshProgram: ssh });
        try {
          await expect(gitBashMissing.probe()).rejects.toMatchObject({ failure: 'executor_not_found_windows' });
        } finally {
          gitBashMissing.dispose();
        }

        writeFileSync(join(dir, 'mode'), 'old');
        const oldBridge = new SshKapBridge({ host: 'win-old' }, { sshProgram: ssh });
        try {
          await expect(oldBridge.probe()).rejects.toMatchObject({ failure: 'executor_outdated', remoteVersion: '2.4.0' });
        } finally {
          oldBridge.dispose();
        }

        writeFileSync(join(dir, 'mode'), 'ok');
        writeFileSync(join(dir, 'cmds'), '');
        const bridge = new SshKapBridge({ host: 'win-ok' }, { sshProgram: ssh });
        try {
          const session = await bridge.connect();
          expect(bridge.status).toBe('ready');
          const response = await session.request({ method: 'GET', path: '/healthz', headers: {} });
          expect(response.status).toBe(200);
          const firstCmds = readCmds();
          expect(firstCmds).toHaveLength(3);
          expect(firstCmds[0]).toContain('for p in ');
          expect(firstCmds[1]).toMatch(/^powershell /);
          expect(firstCmds[2]).toMatch(/^powershell /);
        } finally {
          bridge.dispose();
        }

        writeFileSync(join(dir, 'cmds'), '');
        const cachedBridge = new SshKapBridge({ host: 'win-ok' }, { sshProgram: ssh });
        try {
          await cachedBridge.probe();
          const cachedCmds = readCmds();
          expect(cachedCmds).toHaveLength(1);
          expect(cachedCmds[0]).toMatch(/^powershell /);
        } finally {
          cachedBridge.dispose();
        }
      },
    ),
  );

  it('launches an explicit Windows remoteBin directly via PowerShell without POSIX discovery', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync } from 'node:fs';
const cmd = process.argv[process.argv.length - 1];
appendFileSync(${JSON.stringify(join(dir, 'cmds'))}, JSON.stringify(cmd) + '\\n');
console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '2.6.0', windows_ipc: true }));
`,
      async (ssh, dir) => {
        const bridge = new SshKapBridge({ host: 'win-explicit', remoteBin: 'C:\\Program Files\\Kimi\\kimi.exe' }, { sshProgram: ssh });
        try {
          await bridge.probe();
          const cmds = readFileSync(join(dir, 'cmds'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string);
          expect(cmds).toHaveLength(1);
          expect(cmds[0]).toMatch(/^powershell -NoLogo /);
          const script = Buffer.from(cmds[0]!.split(' ').at(-1)!, 'base64').toString('utf16le');
          expect(script).toContain('[System.Text.UTF8Encoding]::new($false)');
          expect(script).toContain(`& 'C:\\Program Files\\Kimi\\kimi.exe' server ensure-daemon --probe`);
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it('falls back to PowerShell for ~/.kimi-code/bin/kimi on Windows cmd/PowerShell shells and invalidates stale Windows platform cache', () =>
    withFakeSsh(
      (dir) => `
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const cmd = process.argv[process.argv.length - 1];
const host = process.argv[process.argv.length - 2];
appendFileSync(${JSON.stringify(join(dir, 'cmds'))}, JSON.stringify(cmd) + '\\n');
const mode = existsSync(${JSON.stringify(join(dir, 'mode'))}) ? readFileSync(${JSON.stringify(join(dir, 'mode'))}, 'utf8').trim() : 'win-cmd';
if (host === 'repointed-host') {
  if (mode === 'win') {
    if (cmd.includes('for p in ')) {
      console.error('p was unexpected at this time.');
      process.exitCode = 1;
    } else if (cmd.startsWith('powershell -NoLogo ')) {
      console.log('__KAP_WIN__');
      console.log('__KAP_CAND__C:\\\\Users\\\\张三\\\\.kimi-code\\\\bin\\\\kimi.exe');
      console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '2.6.0', windows_ipc: true }));
      console.log('__KAP_END__0');
    }
  } else {
    if (cmd.startsWith('powershell -NoLogo ')) {
      console.error('sh: powershell: command not found');
      process.exitCode = 127;
    } else if (cmd.includes('for p in ')) {
      console.log('__KAP_CAND__/usr/local/bin/kimi');
      console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '2.6.0' }));
      console.log('__KAP_END__0');
      console.log('__KAP_OS__%OS% linux-gnu /home/alice');
    }
  }
} else if (host === 'win-placeholder-cmd') {
  if (!cmd.startsWith('powershell -NoLogo ')) {
    console.error('"$HOME"/\\'.kimi-code/bin/kimi\\' is not recognized as an internal or external command, operable program or batch file.');
    process.exitCode = 1;
  } else {
    console.log('__KIMI_ENSURE_DAEMON__' + JSON.stringify({ protocol: ${String(HOST_PROTOCOL_VERSION)}, api_level: ${String(HOST_API_LEVEL)}, version: '2.6.0', windows_ipc: true }));
  }
} else if (host === 'win-tilde-ps-missing') {
  if (!cmd.startsWith('powershell -NoLogo ')) {
    console.error('ParserError: Unexpected token in expression or statement.');
    process.exitCode = 1;
  } else {
    console.error("无法将该路径识别为可执行程序");
    process.exitCode = 127;
  }
}
`,
      async (ssh, dir) => {
        const placeholderBridge = new SshKapBridge(
          { host: 'win-placeholder-cmd', remoteBin: '~/.kimi-code/bin/kimi' },
          { sshProgram: ssh },
        );
        try {
          await expect(placeholderBridge.probe()).resolves.toBeUndefined();
        } finally {
          placeholderBridge.dispose();
        }

        const missingTildeBridge = new SshKapBridge(
          { host: 'win-tilde-ps-missing', remoteBin: '~/missing/kimi' },
          { sshProgram: ssh },
        );
        try {
          await expect(missingTildeBridge.probe()).rejects.toMatchObject({
            failure: 'executor_not_found_windows',
          });
        } finally {
          missingTildeBridge.dispose();
        }

        writeFileSync(join(dir, 'mode'), 'win');
        const firstBridge = new SshKapBridge({ host: 'repointed-host' }, { sshProgram: ssh });
        try {
          await expect(firstBridge.probe()).resolves.toBeUndefined();
        } finally {
          firstBridge.dispose();
        }

        writeFileSync(join(dir, 'mode'), 'linux');
        const repointedBridge = new SshKapBridge({ host: 'repointed-host' }, { sshProgram: ssh });
        try {
          await expect(repointedBridge.probe()).resolves.toBeUndefined();
        } finally {
          repointedBridge.dispose();
        }
      },
    ),
  );
});

describe('host auto-connect', () => {
  function managerWith(section: Record<string, { host: string; enabled?: boolean }>) {
    let listener: ((event: { domain: string }) => void) | undefined;
    const config = {
      ready: Promise.resolve(),
      get: <T,>() => section as T,
      replace: vi.fn(async () => {}),
      onDidSectionChange: (next: typeof listener) => {
        listener = next;
        return { dispose() {} };
      },
    };
    const core = {
      accessor: {
        get: (service: unknown) => {
          if (service === IConfigService) return config;
          throw new Error(`unexpected service ${String(service)}`);
        },
      },
    };
    const manager = new HostBridgeManager(core as never);
    return { manager, changeHosts: () => listener?.({ domain: 'hosts' }) };
  }

  it('connects enabled hosts once a client has connected, including hosts added later', async () => {
    const started: string[] = [];
    const start = vi.spyOn(SshKapBridge.prototype, 'start').mockImplementation(function (this: SshKapBridge) {
      started.push((this as unknown as { entry: { host: string } }).entry.host);
    });
    const section: Record<string, { host: string; enabled?: boolean }> = {
      dev: { host: 'dev-box' },
      off: { host: 'off-box', enabled: false },
    };
    const { manager, changeHosts } = managerWith(section);
    try {
      changeHosts();
      expect(started).toEqual([]);
      manager.activate();
      manager.activate();
      await vi.waitFor(() => {
        expect(started).toEqual(['dev-box']);
      });
      section['added'] = { host: 'added-box' };
      changeHosts();
      expect(started).toEqual(['dev-box', 'added-box']);
      section['off'] = { host: 'off-box' };
      changeHosts();
      expect(started).toEqual(['dev-box', 'added-box', 'off-box']);
    } finally {
      start.mockRestore();
      manager.close();
    }
  });

  it('recovers enabled hosts once activated and ignores recover calls while inactive', async () => {
    const recovered: string[] = [];
    const start = vi.spyOn(SshKapBridge.prototype, 'start').mockImplementation(() => {});
    const recover = vi.spyOn(SshKapBridge.prototype, 'recover').mockImplementation(function (this: SshKapBridge) {
      recovered.push((this as unknown as { entry: { host: string } }).entry.host);
    });
    const section: Record<string, { host: string; enabled?: boolean }> = {
      dev: { host: 'dev-box' },
      off: { host: 'off-box', enabled: false },
    };
    const { manager } = managerWith(section);
    try {
      manager.recover();
      expect(recovered).toEqual([]);

      manager.activate();
      await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
      manager.recover();
      expect(recovered).toEqual(['dev-box']);
    } finally {
      recover.mockRestore();
      start.mockRestore();
      manager.close();
    }
  });
});

describe('host HTTP session', () => {
  it('rejects a pending request when the transport closes', async () => {
    let stream: Duplex;
    stream = new Duplex({
      read() {},
      write(chunk, encoding, callback) {
        Duplex.prototype.write.call(stream, chunk, encoding, callback);
      },
    });
    const session = new StdioHostSession(stream);
    const pending = session.request({ method: 'GET', path: '/held', headers: {} });
    stream.destroy();
    await expect(pending).rejects.toMatchObject({ failure: 'unavailable' });
  });

  it('sends nothing to the host for a request that is already cancelled, too large or made after the connection ended', async () => {
    const written: string[] = [];
    const session = new StdioHostSession(new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        written.push(String(chunk));
        callback();
      },
    }));
    const request = { method: 'POST', path: '/upload', headers: {} };
    await expect(session.request({ ...request, signal: AbortSignal.abort() })).rejects.toMatchObject({ failure: 'cancelled' });
    await expect(session.request({ ...request, body: Buffer.alloc(HOST_RPC_MAX_BODY_BYTES + 1) })).rejects.toMatchObject({
      failure: 'body_too_large',
      message: `HTTP body exceeds the ${String(HOST_RPC_MAX_BODY_BYTES)} byte host proxy limit`,
    });
    session.close();
    await expect(session.request(request)).rejects.toMatchObject({ failure: 'unavailable', message: 'host session is closed' });
    expect(written).toEqual([]);
  });

  it('rejects concurrent in-flight requests without uncaught EPIPE when ssh exits mid-write', () =>
    withFakeSsh(
      `
console.log('__KIMI_ENSURE_DAEMON__${JSON.stringify({ protocol: HOST_PROTOCOL_VERSION, api_level: HOST_API_LEVEL, version: '1.2.3' })}');
process.stdin.once('data', () => process.exit(1));
`,
      async (ssh) => {
        const bridge = new SshKapBridge({ host: '192.0.2.1', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          const session = await bridge.connect();
          const body = Buffer.alloc(256 * 1024, 'x');
          await Promise.all(
            Array.from({ length: 4 }, () =>
              expect(session.request({ method: 'POST', path: '/upload', headers: {}, body }))
                .rejects.toMatchObject({ name: 'HostRequestError', failure: 'unavailable' }),
            ),
          );
        } finally {
          bridge.dispose();
        }
      },
    ),
  );

  it('closes cleanly when an in-flight write fails after the session closes', async () => {
    let settleWrite!: (error?: Error | null) => void;
    const stream = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        settleWrite = callback;
      },
    });
    const session = new StdioHostSession(stream);
    const pending = session.request({ method: 'GET', path: '/held', headers: {} });
    const closed = once(stream, 'close');
    session.close();
    await expect(pending).rejects.toMatchObject({ failure: 'unavailable' });
    settleWrite(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    await closed;
    expect(stream.listenerCount('error')).toBe(0);
  });

  it('cancels a timed out request and ignores its late response', () =>
    withFakeSsh(
      (dir) => `
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
console.log('__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}');
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.type === 'http.cancel') {
    writeFileSync(${JSON.stringify(join(dir, 'cancel'))}, line + '\\n');
    console.log(JSON.stringify({ type: 'http.res', id: frame.id, status: 200, headers: {} }));
  }
}
`,
      async (ssh, dir) => {
        const bridge = new SshKapBridge({ host: 'dev', remoteBin: 'kimi' }, { sshProgram: ssh });
        try {
          const session = await bridge.connect();
          const request = session.request({
            method: 'GET', path: '/held', headers: {}, timeoutMs: 10,
          });
          await expect(request).rejects.toThrow('host request timed out');
          await vi.waitFor(() => expect(readFileSync(join(dir, 'cancel'), 'utf8')).toContain('"type":"http.cancel"'));
        } finally {
          bridge.dispose();
        }
      },
    ),
  );
});

describe('host WebSocket backpressure', () => {

  it('pauses a client while ssh is blocked and resumes after drain', async () => {
    const app = Fastify();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === 'string') throw new Error('missing test server address');
    const received: string[] = [];
    let blocked = false;
    let release!: () => void;
    const drain = new Promise<void>((resolve) => { release = resolve; });
    const session = {
      request: async () => { throw new Error('unexpected HTTP request'); },
      openWebSocket: (_path: string, handlers: { onMessage(data: string): void; onBackpressure(blocked: boolean): void }) => ({
        send: (data: string) => {
          received.push(data);
          if (blocked) {
            handlers.onBackpressure(true);
            void drain.then(() => {
              handlers.onBackpressure(false);
            });
          }
        },
        close() {},
      }),
    };
    app.server.on('upgrade', (req, upgradeSocket, head) => {
      void proxyHostWebSocket({ session: () => session } as never, { hostId: 'dev', path: '/api/v1/ws' }, req, upgradeSocket, head);
    });
    const ws = new WebSocketClient(`ws://127.0.0.1:${address.port}/api/v1/hosts/dev/proxy/api/v1/ws`);
    try {
      await new Promise<void>((resolve) => ws.once('open', resolve));
      blocked = true;
      ws.send('first');
      await vi.waitFor(() => {
        expect(received).toEqual(['first']);
      });
      ws.send('second');
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(received).toEqual(['first']);
      release();
      await vi.waitFor(() => {
        expect(received).toEqual(['first', 'second']);
      });
    } finally {
      ws.terminate();
      await app.close();
    }
  });

  it('filters hidden remote session and workspace events for a desktop caller while keeping subscribed deletions', async () => {
    const app = Fastify();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === 'string') throw new Error('missing test server address');
    let push!: (data: string) => void;
    const sent: string[] = [];
    const session = {
      request: async () => { throw new Error('unexpected HTTP request'); },
      openWebSocket: (_path: string, handlers: { onMessage(data: string): void }) => {
        push = handlers.onMessage;
        return { send: (data: string) => { sent.push(data); }, close() {} };
      },
    };
    app.server.on('upgrade', (req, upgradeSocket, head) => {
      void proxyHostWebSocket(
        { session: () => session } as never,
        { hostId: 'dev', path: '/api/v1/ws' },
        req,
        upgradeSocket,
        head,
        'desktop',
      );
    });
    const ws = new WebSocketClient(`ws://127.0.0.1:${address.port}/api/v1/hosts/dev/proxy/api/v1/ws`);
    const frames: Record<string, unknown>[] = [];
    ws.on('message', (raw) => {
      const text = Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') : Buffer.from(raw as Buffer).toString('utf8');
      frames.push(JSON.parse(text) as Record<string, unknown>);
    });
    try {
      await new Promise<void>((resolve) => ws.once('open', resolve));
      ws.send(JSON.stringify({ type: 'subscribe', request_id: 'r1', session_id: 's-hidden' }));
      await vi.waitFor(() => expect(sent).toHaveLength(1));

      push(JSON.stringify({ type: 'session', change: 'created', session: { id: 's-hidden', visibility: ['cli'] } }));
      push(JSON.stringify({ type: 'session', change: 'created', session: { id: 's-web', visibility: ['desktop', 'cli'] } }));
      push(JSON.stringify({ type: 'workspace', change: 'created', workspace: { id: 'wd_1', visibility: ['cli'] } }));
      push(JSON.stringify({ type: 'session', change: 'deleted', session: { id: 's-other-hidden', visibility: ['cli'] } }));
      push(JSON.stringify({ type: 'session', change: 'deleted', session: { id: 's-hidden', visibility: ['cli'] } }));

      await vi.waitFor(() => expect(frames).toHaveLength(2));
      expect(frames).toEqual([
        { type: 'session', change: 'created', session: { id: 's-web', visibility: ['desktop', 'cli'] } },
        { type: 'session', change: 'deleted', session: { id: 's-hidden', visibility: ['cli'] } },
      ]);
    } finally {
      ws.terminate();
      await app.close();
    }
  });

  it('buffers a maximum-size body frame and closes the RPC stream once its send buffer exceeds the limit', async () => {
    const stream = new Duplex({ read() {}, write() {} });
    const onClose = vi.fn();
    const rpc = new JsonlRpcStream<{ type: string; body: string }>(stream, () => {}, () => {}, onClose);
    const body = Buffer.alloc(HOST_RPC_MAX_BODY_BYTES).toString('base64');
    rpc.write({ type: 'http.res', body });
    expect(stream.destroyed).toBe(false);
    for (let frame = 0; frame < 3; frame += 1) rpc.write({ type: 'http.res', body });
    expect(stream.destroyed).toBe(true);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ name: 'RpcBackpressureError' })));
  });
});

describe('jsonl rpc stream', () => {
  it('reports a transport error through onClose without an unhandled readline error', async () => {
    const stream = new PassThrough();
    const onClose = vi.fn();
    new JsonlRpcStream(stream, () => {}, () => {}, onClose);
    const closed = new Promise<void>((resolve) => {
      stream.once('close', resolve);
    });
    const failure = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    stream.destroy(failure);
    await closed;
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledWith(failure);
    expect(stream.listenerCount('error')).toBe(0);
  });

  it('guards against late in-flight write errors after dispose until the stream closes', async () => {
    let settleWrite!: (error?: Error | null) => void;
    const stream = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        settleWrite = callback;
      },
    });
    const onClose = vi.fn();
    const rpc = new JsonlRpcStream(stream, () => {}, () => {}, onClose);
    rpc.write({ type: 'http.req' });
    rpc.dispose();
    expect(stream.listenerCount('error')).toBeGreaterThan(0);
    const closed = new Promise<void>((resolve) => {
      stream.once('close', resolve);
    });
    settleWrite(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    await closed;
    expect(onClose).not.toHaveBeenCalled();
    expect(stream.listenerCount('error')).toBe(0);
  });
});

describe('host management routes', () => {
  it('tests, creates, updates and removes hosts through the real HTTP API', async () => {
    const home = await mkdtemp(join(tmpdir(), 'kimi-hosts-routes-'));
    const server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    const probe = vi.spyOn(SshKapBridge.prototype, 'probe').mockResolvedValue(undefined);
    const request = (method: string, path: string, body?: unknown) => fetch(`http://127.0.0.1:${server.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${server.authTokenService.getToken()}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    try {
      const tested = await request('POST', '/api/v1/hosts:test', { host: 'dev@example.test' });
      expect(tested.status).toBe(200);
      expect(await tested.json()).toMatchObject({ code: 0, data: { connected: true } });
      expect(probe).toHaveBeenCalledOnce();
      const created = await request('PUT', '/api/v1/hosts/dev', { host: 'dev@example.test', name: 'Dev' });
      expect(created.status).toBe(200);
      await request('PUT', '/api/v1/hosts/other', { host: 'other.example.test' });
      const updated = await request('PUT', '/api/v1/hosts/dev', { host: 'new.example.test', enabled: false });
      expect(updated.status).toBe(200);
      const overlong = await request('PUT', '/api/v1/hosts/long', { host: 'long.example.test', name: '😀'.repeat(33) });
      expect(await overlong.json()).toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        msg: 'name: Too big: expected string to have <=64 characters',
      });
      const connected = await request('POST', '/api/v1/hosts:connect', { id: 'dev' });
      expect(await connected.json()).toMatchObject({ data: { id: 'dev', enabled: false, status: 'disconnected' } });
      const listed = await request('GET', '/api/v1/hosts');
      expect(await listed.json()).toMatchObject({ data: { hosts: [
        { id: 'dev', host: 'new.example.test', enabled: false, status: 'disconnected' },
        { id: 'other', host: 'other.example.test' },
      ] } });
      expect((await request('DELETE', '/api/v1/hosts/dev')).status).toBe(200);
      const remaining = await request('GET', '/api/v1/hosts');
      expect(await remaining.json()).toEqual({ code: 0, msg: 'success', data: { hosts: [{ id: 'other', host: 'other.example.test', status: 'pending' }] }, request_id: expect.any(String) });
    } finally {
      vi.restoreAllMocks();
      await server.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('host aggregation after idle exit', () => {
  it.each([false, true])(
    'uses one on-demand SSH connection for concurrent listings (slow startup: %s)',
    (slow) => withFakeSsh(
      (dir) => `
import { appendFileSync, existsSync, watch } from 'node:fs';
import { createInterface } from 'node:readline';
const count = ${JSON.stringify(join(dir, 'count'))};
const waking = existsSync(count);
appendFileSync(count, 'x');
async function serve() {
  if (waking) {
    await new Promise((resolve) => {
      const watcher = watch(${JSON.stringify(dir)}, check);
      function check() {
        if (existsSync(${JSON.stringify(join(dir, 'hold'))})) return;
        watcher.close();
        resolve();
      }
      check();
    });
  }
  console.log('__KIMI_ENSURE_DAEMON__{"protocol":${String(HOST_PROTOCOL_VERSION)},"api_level":${String(HOST_API_LEVEL)},"version":"1.2.3"}');
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (!waking) break;
    const items = frame.path === '/api/v1/workspaces' ? [{
      id: 'wm_00000000-0000-4000-8000-000000000001', kind: 'managed', root: '/srv/example',
      name: 'example', additional_dirs: [], created_at: '2026-01-01T00:00:00.000Z',
      last_opened_at: '2026-01-01T00:00:00.000Z', session_count: 0,
    }] : [];
    const body = Buffer.from(JSON.stringify({ code: 0, data: { items, total: items.length, has_more: false } })).toString('base64');
    console.log(JSON.stringify({ type: 'http.res', id: frame.id, status: 200, headers: {}, body }));
  }
  process.stdin.destroy();
}
void serve();
`,
      async (ssh, dir) => {
        const entry = { host: 'example.test', remoteBin: 'kimi' };
        const bridge = new SshKapBridge(entry, { sshProgram: ssh });
        const hold = join(dir, 'hold');
        if (slow) writeFileSync(hold, '');
        const server = await startServer({
          hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: dir, logLevel: 'silent',
        });
        const list = vi.spyOn(server.hostBridges, 'list').mockReturnValue([{ id: 'example', entry, bridge }]);
        const get = async (path: string): Promise<unknown> => {
          const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
            headers: { authorization: `Bearer ${server.authTokenService.getToken()}` },
            signal: AbortSignal.timeout(5000),
          });
          return response.json();
        };
        try {
          const session = await bridge.connect();
          await expect(session.request({ method: 'GET', path: '/api/v1/healthz', headers: {} })).rejects.toBeInstanceOf(HostRequestError);
          await vi.waitFor(() => expect(bridge.session).toBeUndefined());
          const listWorkspaces = () => get('/api/v1/workspaces?hosts=include');
          const listSessions = () => get('/api/v1/sessions?hosts=include');
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          const resume = vi.spyOn(bridge, 'resumeIfIdle');
          const pendingFirst = Promise.all([listWorkspaces(), listSessions()]);
          await vi.waitFor(
            () => {
              expect(resume).toHaveBeenCalledTimes(2);
              expect(readFileSync(join(dir, 'count'), 'utf8')).toBe('xx');
            },
            { timeout: 5_000, interval: 10 },
          );
          resume.mockRestore();
          if (slow) await vi.advanceTimersByTimeAsync(2_000);
          const first = await pendingFirst;
          const connected = bridge.session !== undefined;
          if (slow) rmSync(hold);
          const recovered = slow
            ? await Promise.all([listWorkspaces(), listSessions()])
            : first;
          const available = [
            { code: 0, data: { items: [{ name: 'example', host_id: 'example' }] } },
            { code: 0, data: { unavailable_hosts: [] } },
          ];
          expect(connected).toBe(!slow);
          expect(first).toMatchObject(slow ? [
            { code: 0, data: { items: [] } },
            { code: 0, data: { unavailable_hosts: ['example'] } },
          ] : available);
          expect(recovered).toMatchObject(available);
          expect(readFileSync(join(dir, 'count'), 'utf8')).toBe('xx');
        } finally {
          vi.useRealTimers();
          list.mockRestore();
          bridge.dispose();
          await server.close();
        }
      },
    ),
  );
});

describe('host HTTP proxy', () => {
  it.each([
    ['POST', '/feedback/42/attachments/session', 360_000, 200],
    ['POST', '/feedback/42/attachments?kind=media', 360_000, 200],
    ['GET', '/feedback/42/attachments/session', 30_001, 504],
    ['POST', '/feedback/42/attachments/session/other', 30_001, 504],
    ['POST', '/feedback', 30_001, 504],
    ['GET', '/sessions/example/export', 30_001, 200],
    ['GET', '/sessions/example/export', 300_001, 504],
  ] as const)('applies the deadline for %s %s after %i ms', async (method, path, elapsedMs, expectedStatus) => {
    const stream = new PassThrough();
    const session = new StdioHostSession(stream);
    const app = Fastify();
    registerHostProxyRoutes(app, { session: () => session, connect: async () => session, probeHealth: () => {} });
    await app.ready();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sent = once(stream, 'data');
      const response = app.inject({ method, url: `/api/v1/hosts/example/proxy/api/v1${path}` }).then(res => res.statusCode);
      const [frame] = await sent;
      const { id } = JSON.parse(String(frame)) as { id: string };
      await vi.advanceTimersByTimeAsync(elapsedMs);
      stream.write(`${JSON.stringify({ type: 'http.res', id, status: 200, headers: {} })}\n`);
      await expect(response).resolves.toBe(expectedStatus);
    } finally {
      vi.useRealTimers();
      session.close();
      stream.destroy();
      await app.close();
    }
  });

  it('enforces request limits and maps timeouts to gateway responses', async () => {
    const app = Fastify();
    registerHostProxyRoutes(app, {
      session: () => ({
        request: async () => { throw new HostRequestError('timeout', 'host request timed out'); },
        openWebSocket: () => { throw new Error('unexpected websocket'); },
      }),
      probeHealth: () => {},
    } as never);
    await app.ready();
    const timeout = await app.inject({ method: 'GET', url: '/api/v1/hosts/dev/proxy/api/v1/healthz' });
    expect(timeout.statusCode).toBe(504);
    const tooLarge = await app.inject({
      method: 'POST',
      url: '/api/v1/hosts/dev/proxy/api/v1/files',
      headers: { 'content-length': String(HOST_RPC_MAX_BODY_BYTES + 1) },
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json().code).toBe(41301);
    await app.close();
  });

  it.each([
    ['timeout', true],
    ['cancelled', true],
    ['unavailable', false],
  ] as const)('probes host health on %s failure: %s', async (failure, expected) => {
    const app = Fastify();
    const probeHealth = vi.fn();
    registerHostProxyRoutes(app, {
      session: () => ({
        request: async () => { throw new HostRequestError(failure, failure); },
        openWebSocket: () => { throw new Error('unexpected websocket'); },
      }),
      connect: async () => { throw new Error('unexpected connect'); },
      probeHealth,
    });
    await app.ready();
    await app.inject({ method: 'GET', url: '/api/v1/hosts/dev/proxy/api/v1/models' });
    expect(probeHealth.mock.calls).toEqual(expected ? [['dev']] : []);
    await app.close();
  });

  it.each(['/sessions/s1/messages', '/feedback/42/attachments/session', '/feedback/42/attachments?kind=media'])('cancels the remote %s request when the client disconnects', async (path) => {
    const app = Fastify();
    const stream = new PassThrough();
    const session = new StdioHostSession(stream);
    registerHostProxyRoutes(app, { session: () => session, connect: async () => session, probeHealth: () => {} });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === 'string') throw new Error('missing test server address');
    const socket = createConnection({ host: '127.0.0.1', port: address.port });
    try {
      await once(socket, 'connect');
      const sent = once(stream, 'data');
      socket.write(`POST /api/v1/hosts/dev/proxy/api/v1${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx`);
      const [frame] = await sent;
      const { id } = JSON.parse(String(frame)) as { id: string };
      const cancelled = once(stream, 'data');
      socket.destroy();
      const [cancel] = await cancelled;
      expect(JSON.parse(String(cancel))).toEqual({ type: 'http.cancel', id });
    } finally {
      socket.destroy();
      session.close();
      stream.destroy();
      await app.close();
    }
  });
});

interface ManagedHostPair {
  readonly local: Awaited<ReturnType<typeof startServer>>;
  readonly remote: Awaited<ReturnType<typeof startServer>>;
  readonly localHome: string;
  readonly remoteHome: string;
  readonly session: HostSession;
  readonly paths: string[];
}

const HAS_UNIX_SOCKETS = process.platform !== 'win32';

function streamTo(app: FastifyInstance): Duplex {
  const [caller, stream] = duplexPair();
  attachRpcStream(stream, { app, wssV1: new WebSocketServer({ noServer: true }) });
  return caller;
}

async function withManagedHostPair(
  fetchImpl: (input: unknown, init?: RequestInit) => Promise<Response>,
  run: (pair: ManagedHostPair) => Promise<void>,
): Promise<void> {
  const localHome = await mkdtemp(join(tmpdir(), 'kimi-host-local-'));
  const remoteHome = await mkdtemp(join(tmpdir(), 'kimi-host-remote-'));
  vi.stubGlobal('fetch', vi.fn(fetchImpl));
  writeFileSync(join(localHome, 'config.toml'), '[hosts.dev]\nhost = "dev"\n');
  const env = { KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0', KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0' };
  const local = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: localHome, logLevel: 'silent', env });
  const remote = await startServer({
    hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: remoteHome, logLevel: 'silent',
    ...(HAS_UNIX_SOCKETS ? { socketPath: join(remoteHome, 'daemon.sock') } : { disableAuth: true }), managedBy: 'ensure-daemon', env,
  });
  const client = HAS_UNIX_SOCKETS ? createConnection(join(remoteHome, 'daemon.sock')) : streamTo(remote.app);
  const pending = new Map<string, (response: HostHttpResponse) => void>();
  createInterface({ input: client, crlfDelay: Infinity }).on('line', (line) => {
    const frame = JSON.parse(line) as { id?: string; status?: number; headers?: OutgoingHttpHeaders; body?: string };
    if (frame.id === undefined) return;
    pending.get(frame.id)?.({ status: frame.status ?? 500, headers: frame.headers ?? {}, body: Buffer.from(frame.body ?? '', 'base64') });
    pending.delete(frame.id);
  });
  const paths: string[] = [];
  let requestId = 0;
  const session: HostSession = {
    request: (input: HostHttpRequest) => new Promise<HostHttpResponse>((resolve) => {
      const id = `req-${String(++requestId)}`;
      paths.push(input.path);
      pending.set(id, resolve);
      client.write(`${JSON.stringify({ type: 'http.req', id, method: input.method, path: input.path, headers: input.headers, body: input.body?.toString('base64') })}\n`);
    }),
    openWebSocket: () => { throw new Error('not used'); },
  };
  vi.spyOn(SshKapBridge.prototype, 'connect').mockResolvedValue(session);
  vi.spyOn(SshKapBridge.prototype, 'session', 'get').mockReturnValue(session);
  try {
    await run({ local, remote, localHome, remoteHome, session, paths });
  } finally {
    client.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    local.hostBridges.close();
    await local.close();
    await remote.close();
    await rm(localHome, { recursive: true, force: true });
    await rm(remoteHome, { recursive: true, force: true });
  }
}

describe('host account', () => {
  it('lets a managed host sign in and renew with its own Kimi login', async () => {
    const now = Math.floor(Date.now() / 1000);
    const account = createKimiServices({
      accessToken: 'remote-access',
      refreshToken: 'remote-refresh',
      nextTokens: { access: 'remote-access-2', refresh: 'remote-refresh-next', scope: '' },
      deviceCode: { userCode: 'ABCD-1234', interval: 600 },
      managedModels: [{ id: 'test-model', limit: { context: 100_000 } }],
    });
    await withManagedHostPair(
      (input, init) => {
        if (String(input).endsWith('/api/oauth/token') && typeof init?.body !== 'string') {
          throw new TypeError('expected form body');
        }
        return account.fetch(String(input), init);
      },
      async ({ local, remote, localHome, remoteHome, session, paths }) => {
        const localStorage = new FileTokenStorage(join(localHome, 'credentials'));
        const remoteStorage = new FileTokenStorage(join(remoteHome, 'credentials'));
        writeFileSync(join(remoteHome, KIMI_REGION_MARKER_FILENAME), 'mainland-cn');
        await localStorage.save('kimi-code', {
          accessToken: 'local-access', refreshToken: 'local-refresh', expiresAt: now + 3600, expiresIn: 3600, scope: '', tokenType: 'Bearer',
        });
        await remoteStorage.save('kimi-code', {
          accessToken: 'remote-access', refreshToken: 'remote-refresh', expiresAt: now + 10, expiresIn: 3600, scope: '', tokenType: 'Bearer',
        });
        const manager = local.hostBridges;
        const remoteJson = async (method: string, path: string, body?: unknown) => {
          const response = await session.request({
            method,
            path,
            headers: body === undefined ? {} : { 'content-type': 'application/json' },
            body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
          });
          return { status: response.status, body: JSON.parse(response.body.toString('utf8')) as { code: number; data?: Record<string, unknown> } };
        };

        await manager.connect('dev');
        expect(paths).toEqual([]);

        await expect(
          remote.core.accessor.get(IOAuthService).resolveTokenProvider(KIMI_CODE_PROVIDER_NAME)!.getAccessToken({ force: true }),
        ).resolves.toBe('remote-access-2');
        const refreshRequests = account.requests('refresh').map((request) => new URLSearchParams(request.body).get('refresh_token'));
        expect(refreshRequests).toEqual(['remote-refresh']);
        await expect(remoteStorage.load('kimi-code')).resolves.toMatchObject({ refreshToken: 'remote-refresh-next' });
        await expect(localStorage.load('kimi-code')).resolves.toMatchObject({ accessToken: 'local-access', refreshToken: 'local-refresh' });

        await expect(remoteJson('POST', '/api/v1/oauth/login', {})).resolves.toMatchObject({ status: 200, body: { data: { status: 'authenticated' } } });
        await expect(remoteJson('POST', '/api/v1/oauth/logout', {})).resolves.toMatchObject({ status: 200, body: { code: 0 } });
        await expect(remoteStorage.load('kimi-code')).resolves.toBeUndefined();
        await expect(localStorage.load('kimi-code')).resolves.toMatchObject({ refreshToken: 'local-refresh' });
        const started = await remoteJson('POST', '/api/v1/oauth/login', {});
        expect(started).toMatchObject({ status: 200, body: { code: 0 } });
        expect(JSON.stringify(started.body.data)).toContain('ABCD-1234');
        await expect(remoteJson('DELETE', '/api/v1/oauth/login')).resolves.toMatchObject({ status: 200 });
        expect(account.requests().filter(({ endpoint }) => !['refresh', 'models', 'device-authorization', 'token'].includes(endpoint))).toEqual([]);
        account.verify();
      },
    );
  }, 30_000);
});

describe('host model providers', () => {
  it('copies portable providers with their models and replaces same-name ones whole', async () => {
    await withManagedHostPair(
      async () => new Response(null, { status: 404 }),
      async ({ local, remote }) => {
        const localConfig = local.core.accessor.get(IConfigService);
        const remoteConfig = remote.core.accessor.get(IConfigService);
        await localConfig.ready;
        await remoteConfig.ready;
        await localConfig.replace('providers', {
          gateway: { type: 'openai', baseUrl: 'https://gateway.example.test/v1', apiKey: 'sk-gateway', customHeaders: { 'x-team': 'core' } },
          taken: { type: 'openai', baseUrl: 'https://taken.example.test/v1', apiKey: 'sk-local' },
          fromEnv: { type: 'openai', baseUrl: 'https://env.example.test/v1', apiKeyEnv: 'GATEWAY_KEY' },
          fromCommand: { type: 'openai', baseUrl: 'https://command.example.test/v1', apiKeyCommand: 'pass show kimi' },
          ollama: { type: 'openai', baseUrl: 'http://127.0.0.1:11434/v1' },
          signedIn: { type: 'openai', oauth: { storage: 'file', key: 'signed-in' } },
        });
        await localConfig.replace('models', {
          'gateway/large': { provider: 'gateway', model: 'large', maxContextSize: 200_000, maxOutputSize: 8_000, adaptiveThinking: true },
          'taken/small': { provider: 'taken', model: 'small', maxContextSize: 32_000 },
          'ollama/local': { provider: 'ollama', model: 'local', maxContextSize: 8_000 },
        });
        await remoteConfig.replace('providers', {
          taken: { type: 'openai', baseUrl: 'https://taken.example.test/v1', apiKeyEnv: 'TAKEN_KEY', oauth: { storage: 'file', key: 'taken' } },
          kept: { type: 'openai', baseUrl: 'https://kept.example.test/v1', apiKey: 'sk-kept' },
        });
        await remoteConfig.replace('models', { 'taken/remote-only': { provider: 'taken', model: 'remote-only', maxContextSize: 16_000 } });
        const manager = local.hostBridges;

        const result = await manager.copyProviders('dev');
        expect(result).toEqual({ providers: ['gateway', 'taken'] });
        const providers = remoteConfig.inspect<Record<string, Record<string, unknown>>>('providers').userValue ?? {};
        expect(providers['gateway']).toMatchObject({ apiKey: 'sk-gateway', customHeaders: { 'x-team': 'core' } });
        expect(providers['taken']).toEqual({ type: 'openai', baseUrl: 'https://taken.example.test/v1', apiKey: 'sk-local' });
        expect(providers['kept']).toMatchObject({ apiKey: 'sk-kept' });
        expect(providers).not.toHaveProperty('fromEnv');
        expect(providers).not.toHaveProperty('fromCommand');
        expect(providers).not.toHaveProperty('ollama');
        expect(providers).not.toHaveProperty('signedIn');
        const models = remoteConfig.inspect<Record<string, Record<string, unknown>>>('models').userValue ?? {};
        expect(models['gateway/large']).toMatchObject({ provider: 'gateway', maxOutputSize: 8_000, adaptiveThinking: true });
        expect(models['taken/small']).toMatchObject({ provider: 'taken', maxContextSize: 32_000 });
        expect(models).not.toHaveProperty('taken/remote-only');
        expect(models).not.toHaveProperty('ollama/local');

        await expect(manager.copyProviders('dev')).resolves.toEqual({ providers: ['gateway', 'taken'] });
        await expect(manager.copyProviders('missing')).rejects.toThrow(/not configured/);
        await expect(collectSharedProviders(local.core)).resolves.not.toHaveProperty('providerRegistries');
      },
    );
  }, 30_000);

  it('copies registry providers together with the registry that holds their credential', async () => {
    await withManagedHostPair(
      async () => new Response(null, { status: 404 }),
      async ({ local, remote }) => {
        const localConfig = local.core.accessor.get(IConfigService);
        const remoteConfig = remote.core.accessor.get(IConfigService);
        await localConfig.ready;
        await remoteConfig.ready;
        await localConfig.replace('providerRegistries', {
          team: { url: 'https://team.example.test/api.json', apiKey: 'sk-team', exclude: ['team_hidden'] },
          envTeam: { url: 'https://env-team.example.test/api.json', apiKeyEnv: 'TEAM_KEY' },
          localTeam: { url: 'http://127.0.0.1:8080/api.json', apiKey: 'sk-local-team' },
          unused: { url: 'https://unused.example.test/api.json', apiKey: 'sk-unused' },
        });
        await localConfig.replace('providers', {
          team_kimi: { type: 'openai', baseUrl: 'https://team.example.test/v1', registry: 'team' },
          envTeam_kimi: { type: 'openai', baseUrl: 'https://env-team.example.test/v1', registry: 'envTeam' },
          localTeam_kimi: { type: 'openai', baseUrl: 'https://local-team.example.test/v1', registry: 'localTeam' },
          orphan_kimi: { type: 'openai', baseUrl: 'https://orphan.example.test/v1', registry: 'missing' },
        });
        await localConfig.replace('models', {
          'team_kimi/k2': { provider: 'team_kimi', model: 'k2', maxContextSize: 100_000 },
          'envTeam_kimi/k2': { provider: 'envTeam_kimi', model: 'k2', maxContextSize: 100_000 },
        });
        await remoteConfig.replace('providerRegistries', {
          team: { url: 'https://stale.example.test/api.json', apiKey: 'sk-stale' },
          kept: { url: 'https://kept.example.test/api.json', apiKey: 'sk-kept' },
        });

        await expect(local.hostBridges.copyProviders('dev')).resolves.toEqual({ providers: ['team_kimi'] });
        const providers = remoteConfig.inspect<Record<string, Record<string, unknown>>>('providers').userValue ?? {};
        expect(Object.keys(providers)).toEqual(['team_kimi']);
        expect(providers['team_kimi']).toMatchObject({ registry: 'team' });
        expect(remoteConfig.inspect('providerRegistries').userValue).toEqual({
          team: { url: 'https://team.example.test/api.json', apiKey: 'sk-team', exclude: ['team_hidden'] },
          kept: { url: 'https://kept.example.test/api.json', apiKey: 'sk-kept' },
        });
        expect(Object.keys(remoteConfig.inspect<Record<string, unknown>>('models').userValue ?? {})).toEqual(['team_kimi/k2']);
        expect(remoteConfig.inspect('defaultModel').userValue).toBe('team_kimi/k2');
      },
    );
  }, 30_000);
});

function rpcClient(connection: string | Duplex) {
  const socket = typeof connection === 'string' ? createConnection(connection) : connection;
  const frames: Array<Record<string, unknown>> = [];
  createInterface({ input: socket, crlfDelay: Infinity }).on('line', (line) => {
    if (line.trim().length > 0) frames.push(JSON.parse(line.trim()) as Record<string, unknown>);
  });
  return {
    socket,
    frames,
    send(frame: Record<string, unknown>) {
      socket.write(`${JSON.stringify(frame)}\n`);
    },
    async next(): Promise<Record<string, unknown>> {
      await vi.waitFor(() => {
        expect(frames.length).toBeGreaterThan(0);
      });
      return frames.shift()!;
    },
  };
}

type RpcTransport = 'stream' | 'unix domain socket';
const RPC_TRANSPORTS: readonly RpcTransport[] = HAS_UNIX_SOCKETS ? ['stream', 'unix domain socket'] : ['stream'];

async function connectRpc(transport: RpcTransport, app: FastifyInstance) {
  if (transport === 'stream') {
    const client = rpcClient(streamTo(app));
    return {
      client,
      close: async () => {
        client.socket.destroy();
        await app.close();
      },
    };
  }
  const dir = mkdtempSync(join(tmpdir(), 'kimi-rpc-'));
  const rpcServer = await startUnixRpcServer(join(dir, 'daemon.sock'), { app, wssV1: new WebSocketServer({ noServer: true }) });
  const client = rpcClient(join(dir, 'daemon.sock'));
  return {
    client,
    close: async () => {
      client.socket.destroy();
      await rpcServer.close();
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('stdio rpc transport', () => {
  it('skips a cancelled HTTP request while the server is starting', async () => {
    const app = Fastify();
    const [caller, stream] = duplexPair();
    const client = rpcClient(caller);
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    const upload = vi.fn(() => ({ done: true }));
    void app.register(async (scope) => {
      await ready;
      scope.post('/upload', upload);
      scope.get('/next', async () => ({ done: true }));
    });
    attachRpcStream(stream, { app, wssV1: new WebSocketServer({ noServer: true }) });
    try {
      client.send({ type: 'http.req', id: 'upload', method: 'POST', path: '/upload', headers: {} });
      client.send({ type: 'http.cancel', id: 'upload' });
      client.send({ type: 'http.req', id: 'next', method: 'GET', path: '/next', headers: {} });
      release();
      expect(await client.next()).toMatchObject({ id: 'next', status: 200 });
      expect(upload).not.toHaveBeenCalled();
    } finally {
      caller.destroy();
      stream.destroy();
      await app.close();
    }
  });

  it('closes a streamed response after its headers without sending a late RPC reply', async () => {
    const app = Fastify();
    const [caller, stream] = duplexPair();
    const client = rpcClient(caller);
    const body = new PassThrough();
    const reading = once(body, 'resume');
    const closed = vi.fn();
    body.once('close', closed);
    app.get('/stream', (_req, reply) => reply.send(body));
    app.get('/ping', async () => ({ ok: true }));
    attachRpcStream(stream, { app, wssV1: new WebSocketServer({ noServer: true }) });
    try {
      client.send({ type: 'http.req', id: 'stream', method: 'GET', path: '/stream', headers: {} });
      await reading;
      body.write('first chunk');
      client.send({ type: 'http.req', id: 'ping', method: 'GET', path: '/ping', headers: {} });
      expect(await client.next()).toMatchObject({ id: 'ping', status: 200 });
      client.send({ type: 'http.cancel', id: 'stream' });
      await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
      client.send({ type: 'http.req', id: 'next', method: 'GET', path: '/ping', headers: {} });
      expect(await client.next()).toMatchObject({ id: 'next', status: 200 });
      expect(client.frames).toHaveLength(0);
    } finally {
      body.destroy();
      caller.destroy();
      stream.destroy();
      await app.close();
    }
  });

  it.each(['cancel frame', 'transport disconnect'])('closes a pending HTTP response on %s', async (action) => {
    const app = Fastify();
    const stream = new PassThrough();
    const closed = vi.fn();
    let started!: () => void;
    let release!: () => void;
    const requestStarted = new Promise<void>((resolve) => { started = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    app.post('/held', async (_req, reply) => {
      reply.raw.once('close', closed);
      started();
      await held;
      return { done: true };
    });
    attachRpcStream(stream, { app, wssV1: new WebSocketServer({ noServer: true }) });
    try {
      stream.write(`${JSON.stringify({
        type: 'http.req', id: 'held', method: 'POST', path: '/held',
        headers: { 'content-type': 'application/json' }, body: Buffer.from('{}').toString('base64'),
      })}\n`);
      await requestStarted;
      if (action === 'cancel frame') stream.write(`${JSON.stringify({ type: 'http.cancel', id: 'held' })}\n`);
      else stream.destroy();
      await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    } finally {
      release();
      stream.destroy();
      await app.close();
    }
  });

  it.skipIf(process.platform === 'win32')('routes HTTP requests and WebSocket frames over a unix domain socket', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-rpc-sock-'));
    const socketPath = join(dir, 'daemon.sock');
    const app = Fastify();
    app.post('/api/v1/echo', async (req) => ({ body: req.body, host: req.headers.host }));
    await app.ready();

    const wssV1 = new WebSocketServer({ noServer: true });
    const remoteAddresses: (string | undefined)[] = [];
    wssV1.on('connection', (ws, req) => {
      remoteAddresses.push(req.socket.remoteAddress);
      ws.on('message', (data) => {
        ws.send(`ack:${Buffer.isBuffer(data) ? data.toString('utf8') : ''}`);
      });
    });

    const rpcServer = await startUnixRpcServer(socketPath, { app, wssV1 });
    const client = rpcClient(socketPath);
    try {
      client.send({
        type: 'http.req',
        id: 'req-1',
        method: 'POST',
        path: '/api/v1/echo',
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ ping: 1 })).toString('base64'),
      });
      const httpRes = await client.next();
      expect(httpRes['type']).toBe('http.res');
      expect(httpRes['status']).toBe(200);
      expect(JSON.parse(Buffer.from(httpRes['body'] as string, 'base64').toString('utf8'))).toEqual({
        body: { ping: 1 },
        host: '127.0.0.1',
      });

      client.send({ type: 'ws.open', id: 'ws-1', path: '/api/v1/ws' });
      client.send({ type: 'ws.msg', id: 'ws-1', data: 'hi' });
      expect(await client.next()).toEqual({ type: 'ws.msg', id: 'ws-1', data: 'ack:hi' });
      expect(remoteAddresses).toEqual([HOST_BRIDGE_REMOTE_ADDRESS]);
    } finally {
      client.socket.destroy();
      await rpcServer.close();
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('admits only the 32-byte IPC key through startServer TLS-PSK socket wiring', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-rpc-auth-'));
    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\kimi-rpc-auth-${basename(dir)}`
        : join(dir, 'daemon.sock');
    const ipcPsk = Buffer.alloc(32, 7);
    const webBearer = 'a'.repeat(32);
    const validateWebCredential = vi.fn(async (candidate: string) => candidate === webBearer);
    const options = {
      socketPath,
      homeDir: dir,
      hostIdentity: TEST_HOST_IDENTITY,
      logLevel: 'silent' as const,
      authTokenService: {
        _serviceBrand: undefined,
        getToken: () => webBearer,
        isValid: validateWebCredential,
      },
    };
    try {
      await expect(startServer({ ...options, ipcPsk: Buffer.alloc(0) })).rejects.toThrow('32-byte key');
      const server = await startServer({ ...options, ipcPsk });
      const tlsSocket = connectIpcTls(socketPath, ipcPsk);
      const client = rpcClient(tlsSocket);
      try {
        await once(tlsSocket, 'secureConnect');
        const wrong = connectIpcTls(socketPath, Buffer.from(webBearer));
        const wrongOutcome = await new Promise<'connected' | 'rejected'>((resolve) => {
          wrong.once('secureConnect', () => resolve('connected'));
          wrong.once('error', () => resolve('rejected'));
          wrong.once('close', () => resolve('rejected'));
        });
        expect(wrongOutcome).toBe('rejected');
        wrong.destroy();
        expect(validateWebCredential).not.toHaveBeenCalled();

        client.send({ type: 'http.req', id: 'meta', method: 'GET', path: '/api/v1/meta', headers: { host: '127.0.0.1' } });
        expect(await client.next()).toMatchObject({ type: 'http.res', status: 200 });
      } finally {
        tlsSocket.destroy();
        await server.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(RPC_TRANSPORTS)('drops a cancelled response and keeps serving later requests over a %s', async (transport) => {
    const app = Fastify();
    let started!: () => void;
    const requestStarted = new Promise<void>((resolve) => { started = resolve; });
    app.get('/held', async () => {
      started();
      await sleep(100);
      return { done: true };
    });
    app.get('/next', async () => ({ done: true }));
    const { client, close } = await connectRpc(transport, app);
    try {
      client.send({ type: 'http.req', id: 'cancel', method: 'GET', path: '/held', headers: {} });
      await requestStarted;
      client.send({ type: 'http.cancel', id: 'cancel' });
      client.send({ type: 'http.req', id: 'next', method: 'GET', path: '/next', headers: {} });
      await vi.waitFor(() => expect(client.frames.some((frame) => frame['id'] === 'next')).toBe(true));
      await sleep(150);
      expect(client.frames.some((frame) => frame['id'] === 'cancel')).toBe(false);
    } finally {
      await close();
    }
  });

  it.each(RPC_TRANSPORTS)('stops reading an oversized response and returns 413 over a %s', async (transport) => {
    const app = Fastify();
    app.get('/large', async () => Buffer.alloc(HOST_RPC_MAX_BODY_BYTES + 1));
    const { client, close } = await connectRpc(transport, app);
    try {
      client.send({ type: 'http.req', id: 'large', method: 'GET', path: '/large', headers: {} });
      expect((await client.next())['status']).toBe(413);
    } finally {
      await close();
    }
  });

  it('reports the stream backlog as the WebSocket buffered amount', async () => {
    const app = Fastify();
    const wssV1 = new WebSocketServer({ noServer: true });
    let connected!: NodeWebSocket;
    wssV1.on('connection', (ws) => { connected = ws; });
    let hold = false;
    let release: (() => void) | undefined;
    const stream = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        if (hold) release = callback;
        else callback();
      },
    });
    attachRpcStream(stream, { app, wssV1 });
    try {
      stream.push(`${JSON.stringify({ type: 'ws.open', id: 'live', path: '/api/v1/ws' })}\n`);
      await vi.waitFor(() => expect(connected).toBeDefined());
      for (let message = 0; message < 100; message += 1) connected.send('x'.repeat(1024));
      expect(connected.bufferedAmount).toBe(0);
      hold = true;
      connected.send('held');
      expect(connected.bufferedAmount).toBeGreaterThan(0);
      release?.();
      expect(connected.bufferedAmount).toBe(0);
    } finally {
      stream.destroy();
      await app.close();
    }
  });

  it('closes the entire RPC stream after sustained backpressure', async () => {
    vi.useFakeTimers();
    try {
      const app = Fastify();
      const wssV1 = new WebSocketServer({ noServer: true });
      let connected!: NodeWebSocket;
      wssV1.on('connection', (ws) => { connected = ws; });
      let stream: Duplex;
      stream = new Duplex({
        highWaterMark: 1,
        read() {},
        write(chunk, encoding, callback) {
          Duplex.prototype.write.call(stream, chunk, encoding, callback);
        },
      });
      attachRpcStream(stream, { app, wssV1 });
      stream.push(`${JSON.stringify({ type: 'ws.open', id: 'slow', path: '/api/v1/ws' })}\n`);
      await vi.waitFor(() => expect(connected).toBeDefined());
      stream.emit('drain');
      connected.send('first');
      stream.emit('drain');
      connected.send('second');
      await vi.advanceTimersByTimeAsync(RPC_BACKPRESSURE_TIMEOUT_MS - 1);
      expect(connected.readyState).toBe(connected.OPEN);
      stream.emit('drain');
      connected.send('third');
      await vi.advanceTimersByTimeAsync(RPC_BACKPRESSURE_TIMEOUT_MS - 1);
      expect(connected.readyState).toBe(connected.OPEN);
      await vi.advanceTimersByTimeAsync(2);
      expect(stream.destroyed).toBe(true);
      expect(connected.readyState).toBe(3);
      await app.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe.skipIf(!HAS_UNIX_SOCKETS)('Unix RPC listener', () => {
  function fixture(prefix = join(tmpdir(), 'rpc-')) {
    const dir = mkdtempSync(prefix);
    const socketPath = join(dir, 'daemon.sock');
    const app = Fastify();
    app.get('/ok', async () => ({ ok: true }));
    const wssV1 = new WebSocketServer({ noServer: true });
    onTestFinished(async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    });

    async function start(path = socketPath) {
      const server = await startUnixRpcServer(path, { app, wssV1 });
      onTestFinished(() => server.close());
      return server;
    }

    return { dir, socketPath, start };
  }

  async function expectServing(socketPath: string) {
    const client = rpcClient(socketPath);
    try {
      client.send({ type: 'http.req', id: 'ok', method: 'GET', path: '/ok', headers: {} });
      expect(await client.next()).toMatchObject({ id: 'ok', status: 200 });
    } finally {
      client.socket.destroy();
    }
  }

  it('publishes only one listener when two servers start concurrently', async () => {
    const { dir, socketPath, start } = fixture();
    const starts = await Promise.allSettled([start(), start()]);
    expect(starts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    expect(starts).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ code: 'EADDRINUSE' }) });
    expect(readdirSync(dir)).toEqual(['daemon.sock']);
    await expectServing(socketPath);
  });

  it('leaves a replacement at the same relative path when the old listener closes', async () => {
    const { dir, socketPath, start } = fixture('.rpc-');
    const first = await start();
    await expect(start()).rejects.toMatchObject({ code: 'EADDRINUSE' });
    unlinkSync(socketPath);
    const second = await start();
    await Promise.all([first.close(), first.close()]);
    await expectServing(socketPath);
    await second.close();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('replaces a stale socket near the Unix socket path limit', async () => {
    const { dir, start } = fixture();
    const padding = 100 - Buffer.byteLength(dir + '//daemon.sock');
    const socketDir = join(dir, 'x'.repeat(padding));
    mkdirSync(socketDir);
    const socketPath = join(socketDir, 'daemon.sock');
    const temp = join(dir, 'dead.sock');
    const dead = createNetServer();
    await once(dead.listen(temp), 'listening');
    renameSync(temp, socketPath);
    await new Promise<void>((resolve) => dead.close(() => resolve()));
    expect(lstatSync(socketPath).isSocket()).toBe(true);

    const server = await start(socketPath);
    const published = lstatSync(socketPath);
    expect(published.isSocket()).toBe(true);
    expect(published.mode & 0o777).toBe(0o600);
    await expectServing(socketPath);
    await server.close();
    expect(readdirSync(socketDir)).toEqual([]);
  });

  it.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)('keeps a live listener when probing it fails with EACCES', async () => {
    const { socketPath, start } = fixture();
    await start();
    chmodSync(socketPath, 0);
    await expect(start()).rejects.toMatchObject({ code: 'EACCES' });
    chmodSync(socketPath, 0o600);
    await expectServing(socketPath);
  });

  it('refuses to replace files or follow symlinks at the socket path', async () => {
    const { socketPath, start } = fixture();
    writeFileSync(socketPath, 'untouched');
    await expect(start()).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(socketPath, 'utf8')).toBe('untouched');
    unlinkSync(socketPath);
    symlinkSync('missing', socketPath);
    await expect(start()).rejects.toMatchObject({ code: 'EEXIST' });
    expect(lstatSync(socketPath).isSymbolicLink()).toBe(true);
  });
});
