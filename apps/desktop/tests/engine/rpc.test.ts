import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createRpcEndpoint,
  nodeMessagePort,
  RpcClosedError,
  RpcRemoteError,
  type RpcEndpoint,
  type RpcHandlers,
  type RpcSide,
} from '../../src/engine/rpc';

interface EngineSide extends RpcSide {
  readonly requests: {
    add(a: number, b: number): Promise<number>;
    fail(code: string): Promise<never>;
    wait(): Promise<string>;
  };
  readonly notifications: {
    log(line: string): void;
  };
}

interface MainSide extends RpcSide {
  readonly requests: {
    lines(): Promise<readonly string[]>;
  };
  readonly notifications: Record<string, never>;
}

const opened: MessageChannel[] = [];

afterEach(() => {
  for (const channel of opened.splice(0)) {
    channel.port1.close();
    channel.port2.close();
  }
});

function connect(engine: RpcHandlers<EngineSide>, main: RpcHandlers<MainSide> = { requests: { lines: () => [] }, notifications: {} }, versions: readonly [number, number] = [1, 1]): {
  toEngine: RpcEndpoint<EngineSide>;
  toMain: RpcEndpoint<MainSide>;
  mainErrors: unknown[];
  engineErrors: unknown[];
} {
  const channel = new MessageChannel();
  opened.push(channel);
  const mainErrors: unknown[] = [];
  const engineErrors: unknown[] = [];
  const toEngine = createRpcEndpoint<MainSide, EngineSide>(nodeMessagePort(channel.port1), main, (error) => { mainErrors.push(error); }, versions[0]);
  const toMain = createRpcEndpoint<EngineSide, MainSide>(nodeMessagePort(channel.port2), engine, (error) => { engineErrors.push(error); }, versions[1]);
  return { toEngine, toMain, mainErrors, engineErrors };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('createRpcEndpoint', () => {
  it('delivers notifications and requests in the order they were sent', async () => {
    const seen: string[] = [];
    const { toEngine } = connect({
      requests: {
        add: (_signal, a, b) => { seen.push(`add ${a}+${b}`); return a + b; },
        fail: () => { throw new Error('unused'); },
        wait: () => 'unused',
      },
      notifications: { log: (line) => { seen.push(`log ${line}`); } },
    });

    toEngine.notify('log', 'turn 3 started');
    const sum = toEngine.request('add', [2, 3]);
    toEngine.notify('log', 'turn 3 ended');

    await expect(sum).resolves.toBe(5);
    await expect.poll(() => seen).toEqual(['log turn 3 started', 'add 2+3', 'log turn 3 ended']);
  });

  it('answers requests in both directions over one channel', async () => {
    const { toEngine, toMain } = connect(
      { requests: { add: (_signal, a, b) => a + b, fail: () => { throw new Error('unused'); }, wait: () => 'unused' }, notifications: { log: () => {} } },
      { requests: { lines: async () => ['a', 'b'] }, notifications: {} },
    );

    await expect(Promise.all([toEngine.request('add', [40, 2]), toMain.request('lines', [])])).resolves.toEqual([42, ['a', 'b']]);
  });

  it('rejects with the remote error name, message and code', async () => {
    const { toEngine } = connect({
      requests: {
        add: () => 0,
        fail: async (_signal, code) => {
          throw Object.assign(new Error(`failed with ${code}`), { name: 'AbortError', code });
        },
        wait: () => 'unused',
      },
      notifications: { log: () => {} },
    });

    const error = await toEngine.request('fail', ['E_BROWSER']).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcRemoteError);
    expect(error).toMatchObject({ name: 'AbortError', message: 'failed with E_BROWSER', code: 'E_BROWSER' });
  });

  it('reports an unknown method as a remote error', async () => {
    const { toEngine } = connect({ requests: {} as never, notifications: {} as never });

    await expect(toEngine.request('add', [1, 1])).rejects.toMatchObject({ name: 'RpcMethodNotFoundError', message: 'Unknown engine RPC method: add' });
  });

  it('aborts the remote handler when the caller cancels and keeps the channel usable', async () => {
    const started = deferred<AbortSignal>();
    const { toEngine } = connect({
      requests: {
        add: (_signal, a, b) => a + b,
        fail: () => { throw new Error('unused'); },
        wait: (signal) => {
          started.resolve(signal);
          return new Promise<string>((resolve) => signal.addEventListener('abort', () => resolve('late'), { once: true }));
        },
      },
      notifications: { log: () => {} },
    });

    const controller = new AbortController();
    const waiting = toEngine.request('wait', [], controller.signal);
    const remoteSignal = await started.promise;
    const reason = new Error('turn cancelled');
    controller.abort(reason);

    await expect(waiting).rejects.toBe(reason);
    await expect.poll(() => remoteSignal.aborted).toBe(true);
    await expect(toEngine.request('add', [1, 2])).resolves.toBe(3);
  });

  it('fails pending and later requests once the other side closes', async () => {
    const started = deferred<void>();
    const { toEngine, toMain } = connect({
      requests: {
        add: (_signal, a, b) => a + b,
        fail: () => { throw new Error('unused'); },
        wait: () => {
          started.resolve();
          return new Promise<string>(() => {});
        },
      },
      notifications: { log: () => {} },
    });
    const closedWith = deferred<Error>();
    toEngine.onDidClose((error) => closedWith.resolve(error));

    const waiting = toEngine.request('wait', []);
    await started.promise;
    toMain.close();

    await expect(waiting).rejects.toBeInstanceOf(RpcClosedError);
    await expect(closedWith.promise).resolves.toBeInstanceOf(RpcClosedError);
    await expect(toEngine.request('add', [1, 1])).rejects.toBeInstanceOf(RpcClosedError);
  });

  it('closes both sides when their protocol versions differ', async () => {
    const { toEngine, toMain } = connect({ requests: {} as never, notifications: {} as never }, undefined, [1, 2]);
    const engineClosed = deferred<Error>();
    const mainClosed = deferred<Error>();
    toEngine.onDidClose((error) => engineClosed.resolve(error));
    toMain.onDidClose((error) => mainClosed.resolve(error));

    await expect(engineClosed.promise).resolves.toMatchObject({ name: 'RpcClosedError' });
    await expect(mainClosed.promise).resolves.toMatchObject({ name: 'RpcClosedError' });
  });

  it('rejects the caller when a handler returns a value that cannot cross the channel', async () => {
    const { toEngine } = connect({
      requests: {
        add: (_signal, a, b) => a + b,
        fail: () => { throw new Error('unused'); },
        wait: () => (() => 'a function') as unknown as string,
      },
      notifications: { log: () => {} },
    });

    await expect(toEngine.request('wait', [])).rejects.toMatchObject({ name: 'DataCloneError' });
    await expect(toEngine.request('add', [1, 2])).resolves.toBe(3);
  });

  it('rejects the caller when a handler throws a value that has no string form', async () => {
    const { toEngine } = connect({
      requests: {
        add: () => 0,
        fail: () => { throw Object.create(null); },
        wait: () => 'unused',
      },
      notifications: { log: () => {} },
    });

    await expect(toEngine.request('fail', ['unused'])).rejects.toMatchObject({ name: 'Error', message: '[object Object]' });
  });

  it('rejects a request whose arguments cannot cross the channel and sends nothing for it', async () => {
    const sent: unknown[] = [];
    const endpoint = createRpcEndpoint<MainSide, EngineSide>({
      postMessage: (message) => { sent.push(structuredClone(message)); },
      onMessage: () => () => {},
      onClose: () => () => {},
      close: () => {},
    }, { requests: { lines: () => [] }, notifications: {} }, () => {});
    const controller = new AbortController();

    const sum = endpoint.request('add', [(() => 1) as unknown as number, 2], controller.signal);
    await expect(sum).rejects.toMatchObject({ name: 'DataCloneError' });
    controller.abort();
    const next = endpoint.request('add', [1, 2]);
    endpoint.close();

    await expect(next).rejects.toBeInstanceOf(RpcClosedError);
    expect(sent).toEqual([
      { t: 'hello', version: 1 },
      { t: 'req', id: 2, method: 'add', args: [1, 2] },
    ]);
  });

  it('reports a notification handler that throws and keeps delivering later messages', async () => {
    const seen: string[] = [];
    const broken = new Error('log sink is full');
    const { toEngine, engineErrors } = connect({
      requests: { add: (_signal, a, b) => a + b, fail: () => { throw new Error('unused'); }, wait: () => 'unused' },
      notifications: {
        log: (line) => {
          if (line === 'first') throw broken;
          seen.push(line);
        },
      },
    });

    toEngine.notify('log', 'first');
    toEngine.notify('log', 'second');

    await expect(toEngine.request('add', [2, 2])).resolves.toBe(4);
    expect(seen).toEqual(['second']);
    expect(engineErrors).toEqual([broken]);
  });

  it('tells every close listener and closes the port when one of them throws', () => {
    const broken = new Error('listener failed');
    const errors: unknown[] = [];
    const calls: string[] = [];
    const endpoint = createRpcEndpoint<MainSide, EngineSide>({
      postMessage: () => {},
      onMessage: () => () => {},
      onClose: () => () => {},
      close: () => { calls.push('port closed'); },
    }, { requests: { lines: () => [] }, notifications: {} }, (error) => { errors.push(error); });
    endpoint.onDidClose(() => { throw broken; });
    endpoint.onDidClose(() => { calls.push('second listener'); });

    endpoint.close();

    expect(calls).toEqual(['second listener', 'port closed']);
    expect(errors).toEqual([broken]);
  });
});
