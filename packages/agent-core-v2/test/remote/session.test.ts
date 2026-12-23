import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

import { programStandIn } from '@moonshot-ai/testkit/fixtures';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { isSshAskpassEnvironment, runSshAskpass, SSH_ASKPASS_PORT_ENV, SSH_ASKPASS_TOKEN_ENV } from '#/remote/askpass';
import { ConnectionClosedError } from '#/remote/protocol/errors';
import { RemoteSession } from '#/remote/client/remoteSession';
import { createSshAskpass, type SshAskpass } from '#/remote/client/sshAskpass';
import { TEST_VERSION } from './helpers/loopback';

const require = createRequire(import.meta.url);
const here = import.meta.dirname;

function tsxCli(): string {
  return join(dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');
}

function loopbackLauncher() {
  return {
    type: 'command' as const,
    program: process.execPath,
    args: [tsxCli(), join(here, 'fixtures', 'exec-server-child.ts')],
    env: { EXEC_SERVER_VERSION: TEST_VERSION },
  };
}

describe('RemoteSession over a subprocess loopback', () => {
  let workDir: string;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'remote-exec-environment-'));
  });

  afterAll(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('exposes the handshake host and runs the fs/process chain', async () => {
    const session = await RemoteSession.connect({
      environmentId: 'loopback',
      launcher: loopbackLauncher(),
    });
    try {
      expect(session.executorVersion).toBe(TEST_VERSION);
      expect(session.host.osKind.length).toBeGreaterThan(0);
      expect(session.host.pathClass).toBe(process.platform === 'win32' ? 'win32' : 'posix');
      expect(session.host.shellPath.length).toBeGreaterThan(0);
      expect(session.host.homeDir.length).toBeGreaterThan(0);
      expect(session.host.cwd.length).toBeGreaterThan(0);
      expect(session.host.tempDir.length).toBeGreaterThan(0);
      expect(session.fs).toBeDefined();
      expect(session.process).toBeDefined();

      const file = join(workDir, 'chain.txt');
      await session.fs.writeText(file, 'chain-data');
      const proc = await session.process.spawn(process.execPath, [
        '-e',
        'process.stdout.write(require("node:fs").readFileSync(process.argv[1], "utf8"))',
        file,
      ], { cwd: workDir });
      const chunks: Buffer[] = [];
      proc.stdout.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      const ended = new Promise<void>((resolve) => {
        proc.stdout.on('end', () => {
          resolve();
        });
      });
      await proc.wait();
      await ended;
      expect(Buffer.concat(chunks).toString()).toBe('chain-data');
    } finally {
      await session.dispose();
    }
  });

  it('lets the executor kill TERM-resistant children before disposing the launcher', async () => {
    const session = await RemoteSession.connect({ environmentId: 'loopback', launcher: loopbackLauncher() });
    let pid: number | undefined;
    const alive = (): boolean => {
      try { process.kill(pid!, 0); return true; } catch { return false; }
    };
    try {
      const proc = await session.process.spawn(process.execPath, ['-e',
        'process.on("SIGTERM", () => {}); process.stdout.write("ready"); setInterval(() => {}, 1000)',
      ], { cwd: workDir });
      pid = proc.pid;
      await new Promise<void>((resolve) => {
        proc.stdout.once('data', () => { resolve(); });
      });
      await session.dispose();
      await vi.waitFor(() => { expect(alive()).toBe(false); }, { timeout: 5_000 });
    } finally {
      await session.dispose();
      if (pid !== undefined && alive()) process.kill(pid, 'SIGKILL');
    }
  });

  it('reports the closed connection and rejects new calls after dispose', async () => {
    const session = await RemoteSession.connect({
      environmentId: 'loopback',
      launcher: loopbackLauncher(),
    });
    const closed: string[] = [];
    session.connection.onDidClose((info) => {
      closed.push(info.kind ?? 'other');
    });
    const proc = await session.process.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    expect(proc.pid).toBeGreaterThan(0);
    await session.dispose();
    expect(closed).toEqual(['client_closed']);
    await expect(session.process.spawn(process.execPath)).rejects.toThrow(ConnectionClosedError);
  });

  it('uses the real askpass helper for a password retry', { timeout: 60_000 }, async () => {
    const binDir = await mkdtemp(join(tmpdir(), 'remote-ssh-password-'));
    const password = 'päss "word"';
    const argsPath = join(binDir, 'args');
    await programStandIn(binDir, 'ssh', `import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(process.env.TEST_ARGS_FILE, args.join('\\n'));
const askpass = process.env.SSH_ASKPASS;
const answer = askpass ? spawnSync(askpass, ["me@dev-box's password: "], { encoding: 'utf8' }) : undefined;
if (answer?.status !== 0 || answer.stdout.replace(/\\r?\\n$/, '') !== process.env.EXPECTED_SSH_PASSWORD) {
  process.stderr.write('Permission denied (publickey,password)\\n' + (answer?.stderr ?? ''));
  process.exit(255);
}
if (args.at(-1) === 'uname -s') {
  process.stdout.write('Linux\\n');
} else {
  process.exit(spawnSync(process.execPath, [process.env.TEST_TSX, process.env.TEST_SERVER], { stdio: 'inherit' }).status ?? 1);
}
`);
    vi.stubEnv('PATH', `${binDir}${delimiter}${process.env['PATH'] ?? ''}`);
    vi.stubEnv('SSH_ASKPASS', '');
    vi.stubEnv('TEST_ARGS_FILE', argsPath);
    vi.stubEnv('EXPECTED_SSH_PASSWORD', password);
    vi.stubEnv('TEST_TSX', tsxCli());
    vi.stubEnv('TEST_SERVER', join(here, 'fixtures', 'exec-server-child.ts'));
    vi.stubEnv('EXEC_SERVER_VERSION', TEST_VERSION);

    let session: RemoteSession | undefined;
    try {
      await expect(RemoteSession.connect({
        environmentId: 'dev-box',
        launcher: { type: 'ssh', host: 'dev-box' },
      })).rejects.toMatchObject({ kind: 'authentication' });

      session = await RemoteSession.connect({
        environmentId: 'dev-box',
        launcher: { type: 'ssh', host: 'dev-box' },
        sshAuth: {
          password,
          command: [process.execPath, tsxCli(), join(here, 'fixtures', 'ssh-askpass-child.ts')],
        },
      });
      expect(session.executorVersion).toBe(TEST_VERSION);
      const args = await readFile(argsPath, 'utf8');
      expect(args).toContain('BatchMode=no');
      expect(args).toContain('NumberOfPasswordPrompts=1');
      expect(args).toContain('StrictHostKeyChecking=accept-new');
      expect(args).not.toContain('BatchMode=yes');
    } finally {
      await session?.dispose();
      await rm(binDir, { recursive: true, force: true });
    }
  });
});


describe('RemoteSession launchers that never become an executor', () => {
  it('names the missing program when docker is not installed', async () => {
    vi.stubEnv('PATH', join(tmpdir(), 'no-such-bin'));
    await expect(RemoteSession.connect({ environmentId: 'example', launcher: { type: 'docker', container: 'web' } }))
      .rejects.toMatchObject({
        name: 'HandshakeError',
        kind: 'executor-exit',
        message: 'executor process exited before the handshake completed (code null, signal null): spawn docker ENOENT',
      });
  });

  it.each([
    ['repeats what the launcher printed', `process.stderr.write('waiting for approval\\n');`, 'initialize timed out after 700ms; executor stderr: waiting for approval'],
    ['says only that time ran out when it printed nothing', '', 'initialize timed out after 700ms'],
  ])('%s when the executor stays silent', async (_label, script, message) => {
    await expect(RemoteSession.connect({
      environmentId: 'example',
      launcher: { type: 'command', program: process.execPath, args: ['-e', `${script} process.stdin.on('end', () => process.exit(0)).resume();`, 'exec-server'] },
      initializeTimeoutMs: 700,
    })).rejects.toMatchObject({ name: 'HandshakeError', kind: 'timeout', message });
  });
});

describe('SSH askpass program', () => {
  let printed: string;

  beforeEach(() => {
    printed = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string, done?: () => void) => {
      printed += chunk;
      done?.();
      return true;
    }) as typeof process.stdout.write);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function answeringServer(answer: string): Promise<{ readonly port: number; readonly requests: string[]; close(): Promise<void> }> {
    const requests: string[] = [];
    const server = createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', (chunk) => {
        requests.push(chunk.toString('utf8'));
        socket.end(answer);
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    return {
      port: (server.address() as AddressInfo).port,
      requests,
      close: () => new Promise((resolve) => { server.close(() => { resolve(); }); }),
    };
  }

  async function ask(port: number, request: string): Promise<string> {
    const socket = createConnection({ host: '127.0.0.1', port });
    let answer = '';
    socket.on('data', (chunk) => { answer += chunk.toString('utf8'); });
    socket.on('error', () => {});
    socket.write(request);
    await once(socket, 'close');
    return answer;
  }

  it('prints the password ssh asked for and nothing to anyone without the token', async () => {
    const askpass = await createSshAskpass({ password: 'päss "word"', command: ['/bin/kimi', 'ssh-askpass'] });
    const wrapper = askpass.env['SSH_ASKPASS']!;
    try {
      expect(isSshAskpassEnvironment(askpass.env)).toBe(true);
      expect(askpass.env['SSH_ASKPASS_REQUIRE']).toBe('force');
      await expect(runSshAskpass(askpass.env)).resolves.toBe(0);
      expect(printed).toBe('päss "word"\n');

      printed = '';
      await expect(runSshAskpass({ ...askpass.env, [SSH_ASKPASS_TOKEN_ENV]: 'guess' })).resolves.toBe(1);
      const port = Number(askpass.env[SSH_ASKPASS_PORT_ENV]);
      const answers = await Promise.all([
        ask(port, `${JSON.stringify({ token: 'guess' })}\n`),
        ask(port, `${JSON.stringify({})}\n`),
        ask(port, 'password please\n'),
        ask(port, 'x'.repeat(5_000)),
      ]);
      expect(answers).toEqual(['', '', '', '']);
      expect(printed).toBe('');
    } finally {
      await askpass.close();
    }
    await expect(runSshAskpass(askpass.env)).resolves.toBe(1);
    expect(printed).toBe('');
    await expect(readFile(wrapper)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    ['text that is not JSON', 'sesame\n'],
    ['a password that is not text', '{"value":42}\n'],
    ['nothing at all', ''],
    ['an endless answer', `{"value":"${'x'.repeat(70 * 1024)}"}\n`],
  ])('fails without printing when the listener answers with %s', async (_label, answer) => {
    const server = await answeringServer(answer);
    try {
      await expect(runSshAskpass({ [SSH_ASKPASS_PORT_ENV]: String(server.port), [SSH_ASKPASS_TOKEN_ENV]: 'token' })).resolves.toBe(1);
      expect(server.requests).toEqual(['{"token":"token"}\n']);
      expect(printed).toBe('');
    } finally {
      await server.close();
    }
  });

  it.each([
    [{}, false],
    [{ [SSH_ASKPASS_PORT_ENV]: '1234' }, false],
    [{ [SSH_ASKPASS_TOKEN_ENV]: 'token' }, false],
    [{ [SSH_ASKPASS_PORT_ENV]: 'http', [SSH_ASKPASS_TOKEN_ENV]: 'token' }, true],
    [{ [SSH_ASKPASS_PORT_ENV]: '0', [SSH_ASKPASS_TOKEN_ENV]: 'token' }, true],
    [{ [SSH_ASKPASS_PORT_ENV]: '65536', [SSH_ASKPASS_TOKEN_ENV]: 'token' }, true],
    [{ [SSH_ASKPASS_PORT_ENV]: '1234', [SSH_ASKPASS_TOKEN_ENV]: '' }, true],
  ])('gives up without printing for the environment %j', async (env, startsAsAskpass) => {
    expect(isSshAskpassEnvironment(env)).toBe(startsAsAskpass);
    await expect(runSshAskpass(env)).resolves.toBe(1);
    expect(printed).toBe('');
  });
});

describe('SSH askpass helper', () => {
  async function createAskpassOnWindows(command: readonly [string, ...string[]]): Promise<SshAskpass> {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      return await createSshAskpass({ password: 'example-password', command });
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  }

  it('points SSH_ASKPASS at the executable itself on Windows instead of writing a POSIX wrapper', async () => {
    const askpass = await createAskpassOnWindows(['C:\\tools\\kimi.exe', 'ssh-askpass']);
    try {
      expect(askpass.env['SSH_ASKPASS']).toBe('C:\\tools\\kimi.exe');
    } finally {
      await askpass.close();
    }
  });

  it('answers a password prompt on Windows but leaves the other Node programs ssh starts, such as a ProxyCommand, alone', { timeout: 60_000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'askpass programs-'));
    const program = join(directory, 'proxy.cjs');
    await writeFile(program, `process.stdout.write('proxy ' + process.argv.slice(2).join(' '));`);
    const askpass = await createAskpassOnWindows([process.execPath, tsxCli(), join(here, 'fixtures', 'ssh-askpass-child.ts')]);
    const run = promisify(execFile);
    const options = { env: { ...process.env, ...askpass.env }, encoding: 'utf8' as const, windowsHide: true };
    try {
      expect((await run(askpass.env['SSH_ASKPASS']!, ["me@dev-box's password: "], options)).stdout).toBe('example-password\n');
      expect((await run(process.execPath, [program], options)).stdout).toBe('proxy ');
      expect((await run(process.execPath, [program, 'dev-box', '22'], options)).stdout).toBe('proxy dev-box 22');
    } finally {
      await askpass.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('SSH platform detection before executor launch', () => {
  let binDir: string;
  let callsPath: string;

  beforeEach(async () => {
    binDir = await mkdtemp(join(tmpdir(), 'kimi-ssh-probe-'));
    callsPath = join(binDir, 'calls');
    await programStandIn(binDir, 'ssh', `import { appendFileSync } from 'node:fs';
const command = process.argv.at(-1);
appendFileSync(process.env.TEST_SSH_CALLS, JSON.stringify(command) + '\\n');
const mode = process.env.TEST_SSH_MODE;
if (mode === 'authentication') {
  process.stderr.write('Permission denied (publickey,password)');
  process.exit(255);
}
if (mode === 'timeout') {
  setInterval(() => {}, 1000);
} else if (command === 'uname -s') {
  if (mode === 'windows' || mode === 'unknown') process.exit(1);
  process.stdout.write(mode === 'msys' ? 'MINGW64_NT-10.0\\n' : 'Linux\\n');
} else if (command.startsWith('powershell ') && Buffer.from(command.split(' ').at(-1), 'base64').toString('utf16le').includes('KIMI_WINDOWS')) {
  if (mode === 'unknown') { process.stderr.write('powershell unavailable'); process.exit(127); }
  process.stdout.write('KIMI_WINDOWS\\r\\n');
} else {
  process.stderr.write('executor failed');
  process.exit(23);
}
`);
    vi.stubEnv('PATH', `${binDir}${delimiter}${process.env['PATH'] ?? ''}`);
    vi.stubEnv('TEST_SSH_CALLS', callsPath);
  });

  afterEach(async () => {
    await rm(binDir, { recursive: true, force: true });
  });

  async function calls(): Promise<string[]> {
    return (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as string);
  }

  async function callsIfAny(): Promise<string[]> {
    try {
      return await calls();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  it.each(['posix', 'windows', 'msys'])('launches exactly once after probing %s and preserves its failure', async (mode) => {
    vi.stubEnv('TEST_SSH_MODE', mode);
    await expect(RemoteSession.connect({
      environmentId: 'example', launcher: { type: 'ssh', host: 'example.test' },
    })).rejects.toMatchObject({ kind: 'executor-exit', exitCode: 23, message: expect.stringContaining('executor failed') });
    const commands = await calls();
    expect(commands).toHaveLength(mode === 'windows' ? 3 : 2);
    expect(commands[0]).toBe('uname -s');
    if (mode === 'posix') {
      expect(commands[1]).toBe(`"$HOME"'/.kimi-code/bin/kimi' 'exec-server' '--listen' 'stdio'`);
    } else {
      expect(commands.at(-1)).toMatch(/^powershell .* -EncodedCommand [A-Za-z0-9+/=]+$/);
      expect(Buffer.from(commands.at(-1)!.split(' ').at(-1)!, 'base64').toString('utf16le')).toContain('/.kimi-code/bin/kimi.exe');
    }
  });

  it('keeps a bare executor invocation free of probes', async () => {
    await expect(RemoteSession.connect({
      environmentId: 'example', launcher: { type: 'ssh', host: 'example.test', remoteBin: 'kimi.exe' },
    })).rejects.toMatchObject({ kind: 'executor-exit', exitCode: 23 });
    expect(await calls()).toEqual(['kimi.exe exec-server --listen stdio']);
  });

  it('stops on authentication failure before probing another shell', async () => {
    vi.stubEnv('TEST_SSH_MODE', 'authentication');
    await expect(RemoteSession.connect({
      environmentId: 'example', launcher: { type: 'ssh', host: 'example.test' },
    })).rejects.toMatchObject({ kind: 'authentication', exitCode: 255 });
    expect(await calls()).toEqual(['uname -s']);
  });

  it('bounds a stalled probe and never starts the executor', async () => {
    vi.stubEnv('TEST_SSH_MODE', 'timeout');
    await expect(RemoteSession.connect({
      environmentId: 'example', launcher: { type: 'ssh', host: 'example.test' }, initializeTimeoutMs: 300,
    })).rejects.toMatchObject({ kind: 'timeout', message: expect.stringContaining('SSH platform probe timed out') });
    expect([[], ['uname -s']]).toContainEqual(await callsIfAny());
  });

  it('reports unsupported shells without passing remoteBin to a probe', async () => {
    vi.stubEnv('TEST_SSH_MODE', 'unknown');
    await expect(RemoteSession.connect({
      environmentId: 'example', launcher: { type: 'ssh', host: 'example.test', remoteBin: '/opt/$(printf INJECTED)/kimi' },
    })).rejects.toMatchObject({ kind: 'executor-exit', message: expect.stringContaining('powershell unavailable') });
    const commands = await calls();
    expect(commands).toHaveLength(2);
    expect(commands.join(' ')).not.toContain('INJECTED');
  });
});
