import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), initMainLogging: vi.fn(), userShell: vi.fn(() => ({ shell: '/bin/ksh' as string | null })), log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('node:os', async original => ({ ...(await original<object>()), userInfo: mocks.userShell }));
vi.mock('../../../src/main/diagnostics/log', () => ({
  defaultMainLogPath: () => 'main.log',
  initMainLogging: mocks.initMainLogging,
  log: mocks.log,
}));

type Env = Record<string, string>;
class LoginShell extends EventEmitter {
  readonly pid = 4242;
  private decoder: StringDecoder | null = null;
  readonly stdout = Object.assign(new EventEmitter(), { setEncoding: (encoding: BufferEncoding) => { this.decoder = new StringDecoder(encoding); } });
  readonly mark: string;
  constructor(readonly path: string, readonly args: string[], readonly options: { env: Env }) {
    super();
    this.mark = /"([0-9a-f]{12})"/.exec(args.at(-1)!)![1]!;
  }
  prints(output: string | Buffer): void {
    const bytes = Buffer.from(output as string);
    this.stdout.emit('data', this.decoder === null ? bytes : this.decoder.write(bytes));
  }
  answer(env: Env): string { return `${this.mark}${JSON.stringify(env)}${this.mark}`; }
  exits(): void { this.emit('close', 0); }
}

let shells: LoginShell[];
let killed: ReturnType<typeof vi.spyOn>;
let probe: typeof import('../../../src/main/system/shell-env');

beforeEach(async () => {
  vi.useFakeTimers();
  shells = [];
  vi.clearAllMocks();
  mocks.spawn.mockImplementation((path: string, args: string[], options: { env: Env }) => {
    const shell = new LoginShell(path, args, options);
    shells.push(shell);
    return shell;
  });
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  killed = vi.spyOn(process, 'kill').mockReturnValue(true);
  vi.stubEnv('SHELL', '/bin/zsh');
  vi.stubEnv('PATH', '/usr/bin');
  for (const name of ['KIMI_DESKTOP_NO_SHELL_ENV', 'KIMI_CODE_HOME', 'KIMI_CODE_PASSWORD', 'MCP_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'KIMI_PROBE_BIN']) vi.stubEnv(name, undefined);
  vi.resetModules();
  probe = await import('../../../src/main/system/shell-env');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function logged(level: 'info' | 'warn'): string { return mocks.log[level].mock.calls.map(([line]) => String(line)).join('\n'); }

describe('the variables of the user\'s login shell', () => {
  it('reach the app through a start file that prints around them, in pieces', async () => {
    const started = probe.startShellEnvProbe();
    const again = probe.startShellEnvProbe();
    const shell = shells[0]!;
    expect([shell.path, shell.args.slice(0, 3), shell.options.env['ELECTRON_RUN_AS_NODE']]).toEqual(['/bin/zsh', ['-l', '-i', '-c'], '1']);
    const answer = shell.answer({ PATH: '/usr/bin:/opt/tools/bin', MCP_TOKEN: 'from-profile', KIMI_CODE_PASSWORD: 'no', ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', KIMI_PROBE_BIN: '/x' });
    shell.prints(`Welcome back!\n{"not":"it"}\n${answer.slice(0, 30)}`);
    shell.prints(`${answer.slice(30)}\nbye\n`);
    expect(process.env['MCP_TOKEN']).toBeUndefined();
    shell.exits();
    await Promise.all([started, again]);
    expect(shells).toHaveLength(1);
    expect([process.env['PATH'], process.env['MCP_TOKEN']]).toEqual(['/usr/bin:/opt/tools/bin', 'from-profile']);
    expect([process.env['KIMI_CODE_PASSWORD'], process.env['ELECTRON_RUN_AS_NODE'], process.env['KIMI_PROBE_BIN']]).toEqual([undefined, undefined, undefined]);
    expect(process.env['ELECTRON_NO_ATTACH_CONSOLE']).toBeUndefined();
    expect(logged('info')).toMatch(/^shell env probe \(\/bin\/zsh\) took=\d+ms imported 2: /);
    expect(['PATH', 'MCP_TOKEN', 'from-profile'].map(text => logged('info').includes(text))).toEqual([true, true, false]);
    expect(mocks.initMainLogging).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    probe.stopShellEnvProbe();
    expect(killed).not.toHaveBeenCalled();
  });

  it('keep letters of other languages that arrive in two pieces', async () => {
    const started = probe.startShellEnvProbe();
    const answer = Buffer.from(shells[0]!.answer({ MCP_TOKEN: 'schlüssel-密钥' }));
    const middle = answer.indexOf('密') + 1;
    shells[0]!.prints(answer.subarray(0, middle));
    shells[0]!.prints(answer.subarray(middle));
    shells[0]!.exits();
    await started;
    expect(process.env['MCP_TOKEN']).toBe('schlüssel-密钥');
  });

  it('move the data folder of the app when the profile sets one', async () => {
    const started = probe.startShellEnvProbe();
    shells[0]!.prints(shells[0]!.answer({ KIMI_CODE_HOME: '/work/kimi' }));
    shells[0]!.exits();
    await started;
    expect(process.env['KIMI_CODE_HOME']).toBe('/work/kimi');
    expect(mocks.initMainLogging).toHaveBeenCalledTimes(1);
    expect(logged('info')).toContain('main log re-targeted to main.log');
  });

  it.each<[string, (shell: LoginShell) => void, boolean, string]>([
    ['ends before it answers', shell => { shell.prints('command not found: nvm\n'); shell.exits(); }, false, 'env mark missing'],
    ['cannot be started', shell => { shell.emit('error', new Error('ENOENT')); }, false, 'ENOENT'],
    ['waits for input for longer than ten seconds', () => { vi.advanceTimersByTime(10_000); }, true, 'exceeded 10000ms'],
    ['prints without end', shell => { shell.prints('y\n'.repeat(3 * 1024 * 1024)); }, true, 'exceeded max output'],
  ])('are left alone, and the app still starts, when the shell %s', async (_name, fail, stopped, reason) => {
    const started = probe.startShellEnvProbe();
    const shell = shells[0]!;
    fail(shell);
    await started;
    expect(killed.mock.calls).toEqual(stopped ? [[-4242, 'SIGKILL']] : []);
    expect(logged('warn')).toMatch(new RegExp(`^shell env probe failed after \\d+ms: .*${reason}`));
    shell.prints(shell.answer({ MCP_TOKEN: 'too late' }));
    shell.exits();
    await Promise.resolve();
    expect([process.env['PATH'], process.env['MCP_TOKEN']]).toEqual(['/usr/bin', undefined]);
  });

  it('are given up when the app quits while the shell is still starting', async () => {
    const started = probe.startShellEnvProbe();
    probe.stopShellEnvProbe();
    expect(killed.mock.calls).toEqual([[-4242, 'SIGKILL']]);
    shells[0]!.exits();
    await started;
    expect(process.env['MCP_TOKEN']).toBeUndefined();
  });

  it.each([['1', 0], ['', 1], ['0', 1]])('are not read when the user switched that off (KIMI_DESKTOP_NO_SHELL_ENV=%j)', async (value, count) => {
    vi.stubEnv('KIMI_DESKTOP_NO_SHELL_ENV', value);
    const started = probe.startShellEnvProbe();
    expect(shells).toHaveLength(count);
    for (const shell of shells) shell.exits();
    await started;
    expect(logged('info').includes('shell env probe disabled via KIMI_DESKTOP_NO_SHELL_ENV')).toBe(count === 0);
  });

  it.each<[string, () => { shell: string | null }, string[]]>([
    ['the account\'s shell', () => ({ shell: '/bin/ksh' }), ['/bin/ksh']],
    ['nothing when the account has none', () => ({ shell: null }), []],
    ['nothing when the account is unknown', () => { throw new Error('no such user'); }, []],
  ])('come from %s when SHELL is empty', async (_name, account, paths) => {
    vi.stubEnv('SHELL', ' ');
    mocks.userShell.mockImplementationOnce(account);
    const started = probe.startShellEnvProbe();
    expect(shells.map(shell => shell.path)).toEqual(paths);
    for (const shell of shells) shell.exits();
    await started;
    expect(logged('warn').includes('no resolvable user shell')).toBe(paths.length === 0);
  });
});
