import { once } from 'node:events';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, vi } from 'vitest';

import { fakeEnvironment } from '../../agent-core-v2/test/environment/stubs';
import { makeSessionContext } from '../../agent-core-v2/src/session/sessionContext/sessionContext';
import type { EnvironmentLease, IHostProcess, IHostProcessService } from '@moonshot-ai/agent-core-v2';

import type { IAcpConnection, IAcpTerminalHandle } from '../src/acp-fs/acpConnection';
import { AcpEnvironmentOverlay } from '../src/acp-terminal/acpTerminalRunner';

function makeConnection(
  options: { terminalEnabled?: boolean; createTerminal?: () => IAcpTerminalHandle } = {},
): IAcpConnection {
  return {
    _serviceBrand: undefined,
    bound: true,
    fsReadTextFile: true,
    fsWriteTextFile: true,
    terminalEnabled: options.terminalEnabled ?? true,
    bind: () => {},
    get: () => ({ createTerminal: async () => options.createTerminal?.() }) as never,
    bindFsCapabilities: () => {},
    bindTerminalCapability: () => {},
    notifyTerminalCreated: () => {},
    onTerminalCreated: () => () => {},
    releaseTerminal: async (handle) => { await handle.release(); },
  };
}

function makeTerminalHandle(): IAcpTerminalHandle {
  return {
    id: 'term-1',
    currentOutput: async () => ({ output: '', truncated: false }),
    waitForExit: async () => ({ exitCode: 0 }),
    kill: async () => ({}),
    release: async () => ({}),
  };
}

function lease(environmentId: string, process: IHostProcessService): EnvironmentLease {
  return {
    environment: Object.assign(fakeEnvironment(environmentId, 'one'), { process }),
    track: <T,>(resource: T): T => resource,
    dispose: () => {},
  };
}

const session = makeSessionContext({
  sessionId: 's1',
  workspaceId: 'workspace',
  sessionDir: '/session',
  sessionScope: 'sessions/s1',
  cwd: '/repo',
});

const bashEnv = { NO_COLOR: '1', TERM: 'dumb' };

describe('AcpEnvironmentOverlay', () => {
  it('routes local Bash-shaped spawns through the ACP terminal', async () => {
    let created = 0;
    const connection = makeConnection({
      createTerminal: () => {
        created += 1;
        return makeTerminalHandle();
      },
    });
    const local = { _serviceBrand: undefined, spawn: async () => ({}) as IHostProcess };
    const overlay = new AcpEnvironmentOverlay(session, connection);
    const decorated = overlay.decorate(lease('local', local));

    expect(decorated.environment.identity.environmentId).toBe('local');
    await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], { env: { ...bashEnv } });
    expect(created).toBe(1);
  });

  it('delegates non-Bash spawns to the original process service', async () => {
    let created = 0;
    const calls: string[] = [];
    const local = {
      _serviceBrand: undefined,
      spawn: async (command: string) => {
        calls.push(command);
        return {} as IHostProcess;
      },
    };
    const decorated = new AcpEnvironmentOverlay(session, makeConnection({
      createTerminal: () => {
        created += 1;
        return makeTerminalHandle();
      },
    })).decorate(lease('local', local));

    await decorated.environment.process!.spawn('rg', ['--files']);
    expect(calls).toEqual(['rg']);
    expect(created).toBe(0);
  });

  it('preserves the local environment status getter', () => {
    const original = lease('local', { _serviceBrand: undefined, spawn: async () => ({}) as IHostProcess });
    const decorated = new AcpEnvironmentOverlay(session, makeConnection()).decorate(original);
    expect(decorated.environment.status).toBe('ready');
    expect(Object.getPrototypeOf(decorated.environment)).toBe(Object.getPrototypeOf(original.environment));
  });

  it('keeps the original process without the terminal capability', async () => {
    const process = { _serviceBrand: undefined, spawn: async () => ({}) as IHostProcess };
    const decorated = new AcpEnvironmentOverlay(session, makeConnection({ terminalEnabled: false }))
      .decorate(lease('local', process));
    expect(decorated.environment.process).toBe(process);
  });

  it('keeps remote process and environment identity unchanged', async () => {
    const process = { _serviceBrand: undefined, spawn: async () => ({}) as IHostProcess };
    const original = lease('test-remote', process);
    const decorated = new AcpEnvironmentOverlay(session, makeConnection()).decorate(original);
    expect(decorated).toBe(original);
    expect(decorated.environment.identity.environmentId).toBe('test-remote');
  });
});

type Snapshot = Awaited<ReturnType<IAcpTerminalHandle['currentOutput']>>;

async function collectSnapshots(
  currentOutput: IAcpTerminalHandle['currentOutput'],
  beforeExit: () => Promise<void>,
  afterExit?: () => Promise<void>,
): Promise<string> {
  const exit = deferred<{ exitCode: number }>();
  const handle = { ...makeTerminalHandle(), currentOutput, waitForExit: () => exit.promise };
  const connection = makeConnection({ createTerminal: () => handle });
  const local = { _serviceBrand: undefined, spawn: async () => { throw new Error('unexpected local spawn'); } };
  const decorated = new AcpEnvironmentOverlay(session, connection).decorate(lease('local', local));
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'build'], { env: bashEnv });
  try {
    const end = once(proc.stdout, 'end');
    let text = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => { text += chunk; });
    await beforeExit();
    exit.resolve({ exitCode: 3 });
    await afterExit?.();
    expect(await proc.wait()).toBe(3);
    await end;
    return text;
  } finally {
    vi.useRealTimers();
    await proc.dispose();
    decorated.dispose();
  }
}

function replay(...snapshots: Snapshot[]): Promise<string> {
  let index = 0;
  return collectSnapshots(
    async () => snapshots[index++]!,
    () => vi.advanceTimersByTimeAsync(250 * (snapshots.length - 1)).then(() => {}),
  );
}

describe('editor terminal output', () => {
  it('keeps a diagnostic when the window first rolls and when a full window moves again', async () => {
    const text = await replay(
      { output: 'start\n编译🎉\n', truncated: false },
      { output: '编译🎉\nerror\n', truncated: true },
      { output: 'error\nfinal\n', truncated: true },
    );
    expect(text).toBe('start\n编译🎉\nerror\nfinal\n');
  });

  it('keeps both sides of a gap and identifies an incomplete first snapshot', async () => {
    const text = await replay(
      { output: 'first failure\n', truncated: true },
      { output: 'last failure\n', truncated: true },
    );
    expect(text).toMatch(/missing.*\nfirst failure\n.*missing.*\nlast failure\n/);
  });

  it('marks ambiguous repeated lines without copying a whole window on every poll', async () => {
    const old = { output: 'step\n'.repeat(1000), truncated: false };
    const moved = { output: 'step\n'.repeat(999) + 'oops\n', truncated: true };
    const text = await replay(old, moved, moved);
    expect(text).toContain(old.output);
    expect(text.split('oops')).toHaveLength(2);
    expect(text).toMatch(/oops\n\[.*missing or repeated/);
    expect(text.length).toBeLessThan(old.output.length + 150);
  });

  it('finishes an outstanding poll before the final read even when more timer ticks arrive', async () => {
    const pending = deferred<Snapshot>();
    const read = vi.fn<IAcpTerminalHandle['currentOutput']>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ output: 'middle\nlast\n', truncated: true });
    const text = await collectSnapshots(read, async () => {
      await vi.advanceTimersByTimeAsync(750);
    }, async () => {
      await vi.advanceTimersByTimeAsync(250);
      expect(read).toHaveBeenCalledTimes(1);
      pending.resolve({ output: 'first\nmiddle\n', truncated: false });
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(text).toBe('first\nmiddle\nlast\n');
  });

  it('keeps the entire next snapshot if only a single character matches', async () => {
    const text = await replay(
      { output: 'done: E', truncated: false },
      { output: 'ERROR 71', truncated: true },
    );
    expect(text).toMatch(/done: E\n.*missing or repeated.*\nERROR 71/);
  });

  it('keeps the earlier output and warns if the final snapshot is unavailable', async () => {
    const read = vi.fn<IAcpTerminalHandle['currentOutput']>()
      .mockResolvedValueOnce({ output: 'build failed', truncated: false })
      .mockRejectedValueOnce(new Error('terminal closed'));
    const text = await collectSnapshots(read, async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(text).toMatch(/^build failed\n.*missing or repeated/);
  });

  it('passes ordinary cumulative output through unchanged', async () => {
    expect(await replay(
      { output: 'ab', truncated: false },
      { output: 'ab', truncated: false },
      { output: 'abc', truncated: false },
    )).toBe('abc');
  });
});
