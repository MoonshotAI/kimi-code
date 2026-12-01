import { describe, expect, it } from 'bun:test';

import { fakeEnvironment } from '../../agent-core-v2/test/environment/stubs';
import { makeSessionContext } from '../../agent-core-v2/src/session/sessionContext/sessionContext';
import type { EnvironmentLease, IHostProcess, IHostProcessService } from '@moonshot-ai/agent-core-v2';

import type { IAcpConnection, IAcpTerminalHandle } from '../src/acp-fs/acpConnection';
import { AcpEnvironmentOverlay, type AcpTerminalTimers } from '../src/acp-terminal/acpTerminalRunner';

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

interface FakeInterval {
  due: number;
  readonly intervalMs: number;
  readonly callback: () => void;
  cancelled: boolean;
  unref(): void;
}

function createFakeTimers(): {
  timers: AcpTerminalTimers;
  advance(byMs: number): Promise<void>;
} {
  let nowMs = 0;
  const intervals: FakeInterval[] = [];
  return {
    timers: {
      setInterval: (callback, intervalMs) => {
        const interval: FakeInterval = {
          due: nowMs + intervalMs,
          intervalMs,
          callback,
          cancelled: false,
          unref: () => {},
        };
        intervals.push(interval);
        return interval;
      },
      clearInterval: (handle) => {
        (handle as FakeInterval).cancelled = true;
      },
    },
    advance: async (byMs) => {
      const limit = nowMs + byMs;
      for (;;) {
        let next: FakeInterval | undefined;
        for (const interval of intervals) {
          if (interval.cancelled || interval.due > limit) continue;
          if (next === undefined || interval.due < next.due) next = interval;
        }
        if (next === undefined) break;
        nowMs = next.due;
        next.due += next.intervalMs;
        next.callback();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      nowMs = limit;
    },
  };
}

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

describe('AcpTerminalProcess truncated output', () => {
  const FOUR_MIB = 4 * 1024 * 1024;
  const NOTICE = '\n[terminal] output truncated at 4 MiB; earlier bytes are not recoverable\n';

  /** What a client that truncates from the beginning reports for `full`. */
  function retained(full: string, limit: number): { output: string; truncated: boolean } {
    if (full.length <= limit) return { output: full, truncated: false };
    return { output: full.slice(full.length - limit), truncated: true };
  }

  /**
   * Distinct, non-repeating filler: the seam search works on content, so a long
   * run of one character would make it ambiguous.
   */
  function filler(tick: number): string {
    let piece = '';
    for (let block = 0; piece.length < 1500; block += 1) {
      piece += `#${tick}.${block}`.padEnd(100, '.');
    }
    return piece.slice(0, 1500);
  }

  function makeSequenceHandle(
    frames: ReadonlyArray<{ output: string; truncated: boolean }>,
  ): IAcpTerminalHandle {
    let index = 0;
    return {
      id: 'term-rolling',
      currentOutput: async () => frames[Math.min(index++, frames.length - 1)]!,
      waitForExit: () => new Promise<never>(() => {}),
      kill: async () => ({}),
      release: async () => ({}),
    };
  }

  it('emits the unseen part of a truncated window instead of dropping it', async () => {
    const { timers, advance } = createFakeTimers();
    const head = 'start-';
    const tail = 'TAIL-after-truncation-31-bytes!';
    const handle = makeSequenceHandle([
      { output: head, truncated: false },
      // Both later frames slid past everything forwarded so far, so every byte
      // of both windows is unseen and none of them may be dropped.
      { output: 'a'.repeat(FOUR_MIB), truncated: true },
      { output: `${'b'.repeat(FOUR_MIB)}${tail}`, truncated: true },
    ]);
    const connection = makeConnection({ terminalEnabled: true, createTerminal: () => handle });
    const local = { _serviceBrand: undefined, spawn: async () => ({}) as IHostProcess };
    const decorated = new AcpEnvironmentOverlay(session, connection, timers).decorate(
      lease('local', local),
    );
    const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], {
      env: bashEnv,
    });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));

    for (let tick = 0; tick < 5; tick += 1) await advance(250);

    const stdout = Buffer.concat(chunks).toString('utf8');
    expect(stdout.split(NOTICE)).toHaveLength(2);
    expect(stdout).toBe(`${head}${NOTICE}${'a'.repeat(FOUR_MIB)}${'b'.repeat(FOUR_MIB)}${tail}`);
  });

  it('forwards nothing more while a truncated window is unchanged', async () => {
    const limit = 4096;
    const { timers, advance } = createFakeTimers();
    const line = 'progress 12%'.padEnd(35, '.');
    const full = line.repeat(Math.ceil((limit + 500) / line.length));
    const window = full.slice(full.length - limit);
    const handle: IAcpTerminalHandle = {
      id: 'term-idle',
      // An idle terminal whose output repeats: every poll reports the same
      // window, so nothing may be forwarded again.
      currentOutput: () => Promise.resolve({ output: window, truncated: true }),
      waitForExit: () => new Promise<never>(() => {}),
      kill: () => Promise.resolve({}),
      release: () => Promise.resolve({}),
    };
    const connection = makeConnection({ terminalEnabled: true, createTerminal: () => handle });
    const local = { _serviceBrand: undefined, spawn: () => Promise.resolve({} as IHostProcess) };
    const decorated = new AcpEnvironmentOverlay(session, connection, timers).decorate(
      lease('local', local),
    );
    const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], {
      env: bashEnv,
    });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));

    for (let tick = 0; tick < 6; tick += 1) await advance(250);

    const stdout = Buffer.concat(chunks).toString('utf8');
    expect(stdout).toBe(`${NOTICE}${window}`);
  });

  it('stops re-emitting the window for a running repetitive producer', async () => {
    const { timers, advance } = createFakeTimers();
    const line = 'y\n';
    let full = line.repeat(FOUR_MIB);
    const handle: IAcpTerminalHandle = {
      id: 'term-phase',
      // 4001 bytes per poll: an odd slide, so the pinned window changes by a
      // phase shift that is not a multiple of the period and the seam cannot be
      // proven from content.
      currentOutput: () => {
        full += line.repeat(2000) + 'x';
        return Promise.resolve({ output: full.slice(full.length - FOUR_MIB), truncated: true });
      },
      waitForExit: () => new Promise<never>(() => {}),
      kill: () => Promise.resolve({}),
      release: () => Promise.resolve({}),
    };
    const connection = makeConnection({ terminalEnabled: true, createTerminal: () => handle });
    const local = { _serviceBrand: undefined, spawn: () => Promise.resolve({} as IHostProcess) };
    const decorated = new AcpEnvironmentOverlay(session, connection, timers).decorate(
      lease('local', local),
    );
    const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], {
      env: bashEnv,
    });
    let forwarded = 0;
    proc.stdout.on('data', (chunk: Buffer) => {
      forwarded += chunk.length;
    });

    for (let tick = 0; tick < 20; tick += 1) await advance(250);

    // Re-emitting the whole window on every poll would be ~80 MiB here.
    expect(forwarded).toBeLessThan(3 * FOUR_MIB);
  });

  it('never skips output that was not forwarded when the tail repeats later', async () => {
    const limit = 4096;
    const { timers, advance } = createFakeTimers();
    const line = 'x'.repeat(63) + '\n';
    const tail = `TAIL-${'z'.repeat(1019)}`;
    const unique = `UNIQUE-${'q'.repeat(2993)}`;
    const base = line.repeat(70) + tail;
    const handle = makeSequenceHandle([
      retained(base, limit),
      retained(`${base}${unique}${tail}`, limit),
    ]);
    const connection = makeConnection({ terminalEnabled: true, createTerminal: () => handle });
    const local = { _serviceBrand: undefined, spawn: () => Promise.resolve({} as IHostProcess) };
    const decorated = new AcpEnvironmentOverlay(session, connection, timers).decorate(
      lease('local', local),
    );
    const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], {
      env: bashEnv,
    });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));

    for (let tick = 0; tick < 4; tick += 1) await advance(250);

    // The second window slid past the forwarded tail and meets the same tail
    // again at its end; anchoring on that repeat would drop the unique block in
    // between, which was never forwarded.
    expect(Buffer.concat(chunks).toString('utf8')).toContain(unique);
  });

  it('keeps forwarding output while the client window stays pinned at the byte limit', async () => {
    const limit = 4096;
    const { timers, advance } = createFakeTimers();
    let full = '';
    const handle: IAcpTerminalHandle = {
      id: 'term-sliding',
      // The client truncates from the beginning to stay within the limit, so
      // from the first truncation on the retained window never grows again.
      currentOutput: () => Promise.resolve(retained(full, limit)),
      waitForExit: () => new Promise<never>(() => {}),
      kill: () => Promise.resolve({}),
      release: () => Promise.resolve({}),
    };
    const connection = makeConnection({ terminalEnabled: true, createTerminal: () => handle });
    const local = { _serviceBrand: undefined, spawn: () => Promise.resolve({} as IHostProcess) };
    const decorated = new AcpEnvironmentOverlay(session, connection, timers).decorate(
      lease('local', local),
    );
    const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], {
      env: bashEnv,
    });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));

    for (let tick = 0; tick < 8; tick += 1) {
      full += filler(tick);
      await advance(250);
    }

    const stdout = Buffer.concat(chunks).toString('utf8');
    expect(stdout.split(NOTICE)).toHaveLength(2);
    expect(stdout.replace(NOTICE, '')).toBe(full);
  });
});

describe('AcpTerminalProcess pump serialization', () => {
  function captureTimers(): { timers: AcpTerminalTimers; polls: Array<() => void> } {
    const polls: Array<() => void> = [];
    return {
      polls,
      timers: {
        setInterval: (callback) => {
          polls.push(callback);
          return { unref: () => {} };
        },
        clearInterval: () => {},
      },
    };
  }

  async function flush(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  it('never runs two pumps at once', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const pending: Array<() => void> = [];
    const handle: IAcpTerminalHandle = {
      id: 'term-serial',
      currentOutput: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => pending.push(resolve));
        inFlight -= 1;
        return { output: 'abc', truncated: false };
      },
      waitForExit: () => new Promise<never>(() => {}),
      kill: async () => ({}),
      release: async () => ({}),
    };
    const { timers, polls } = captureTimers();
    const connection = makeConnection({ terminalEnabled: true, createTerminal: () => handle });
    const local = { _serviceBrand: undefined, spawn: async () => ({}) as IHostProcess };
    const decorated = new AcpEnvironmentOverlay(session, connection, timers).decorate(
      lease('local', local),
    );
    const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], {
      env: bashEnv,
    });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));

    expect(polls).toHaveLength(1);
    polls[0]!();
    polls[0]!();
    await flush();
    expect(maxInFlight).toBe(1);

    for (let step = 0; step < 4 && pending.length > 0; step += 1) {
      pending.shift()!();
      await flush();
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    expect(maxInFlight).toBe(1);
    expect(Buffer.concat(chunks).toString('utf8')).toBe('abc');
  });

  it('lets the final pump of run() wait for an in-flight poll', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    const pending: Array<() => void> = [];
    let exit!: () => void;
    const exited = new Promise<{ exitCode: number }>((resolve) => {
      exit = () => resolve({ exitCode: 0 });
    });
    const handle: IAcpTerminalHandle = {
      id: 'term-final',
      currentOutput: async () => {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => pending.push(resolve));
        inFlight -= 1;
        return { output: calls === 1 ? 'ab' : 'abcd', truncated: false };
      },
      waitForExit: () => exited,
      kill: async () => ({}),
      release: async () => ({}),
    };
    const { timers, polls } = captureTimers();
    const connection = makeConnection({ terminalEnabled: true, createTerminal: () => handle });
    const local = { _serviceBrand: undefined, spawn: async () => ({}) as IHostProcess };
    const decorated = new AcpEnvironmentOverlay(session, connection, timers).decorate(
      lease('local', local),
    );
    const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], {
      env: bashEnv,
    });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));

    polls[0]!();
    await flush();
    expect(maxInFlight).toBe(1);

    exit();
    await flush();
    expect(maxInFlight).toBe(1);

    for (let step = 0; step < 4 && pending.length > 0; step += 1) {
      pending.shift()!();
      await flush();
    }
    await proc.wait();

    expect(maxInFlight).toBe(1);
    expect(Buffer.concat(chunks).toString('utf8')).toBe('abcd');
  });
});

describe('AcpTerminalProcess teardown', () => {
  it('stops polling and ends stdout when waitForExit rejects', async () => {
    const cleared: unknown[] = [];
    const timers: AcpTerminalTimers = {
      setInterval: () => ({ unref: () => {} }),
      clearInterval: (handle) => {
        cleared.push(handle);
      },
    };
    const handle: IAcpTerminalHandle = {
      id: 'term-rejected',
      currentOutput: () => Promise.resolve({ output: '', truncated: false }),
      waitForExit: () => Promise.reject(new Error('terminal wait failed')),
      kill: () => Promise.resolve({}),
      release: () => Promise.resolve({}),
    };
    const connection = makeConnection({ terminalEnabled: true, createTerminal: () => handle });
    const local = { _serviceBrand: undefined, spawn: () => Promise.resolve({} as IHostProcess) };
    const decorated = new AcpEnvironmentOverlay(session, connection, timers).decorate(
      lease('local', local),
    );
    const proc = await decorated.environment.process!.spawn('/bin/bash', ['-c', 'echo hi'], {
      env: bashEnv,
    });
    proc.stdout.resume();

    const settled = await proc.wait().then(
      () => 'resolved',
      (error: unknown) => error,
    );

    expect(settled).toBeInstanceOf(Error);
    expect(cleared).toHaveLength(1);
    expect((proc.stdout as unknown as { writableEnded: boolean }).writableEnded).toBe(true);
  });
});
