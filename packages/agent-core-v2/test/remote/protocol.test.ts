import { afterEach, describe, expect, it, vi } from 'vitest';

import * as environmentProbe from '#/_base/execEnv/environmentProbe';
import * as loginShellPath from '#/_base/execEnv/loginShellPath';
import { probeExecutorEnvironment } from '#/remote/server/environment';
import { RemoteExecConnection } from '#/remote/client/connection';
import { ConnectionClosedError, RequestTimeoutError } from '#/remote/protocol/errors';
import type { BytePipe } from '#/remote/client/execBridge';
import { RemoteProcessService } from '#/os/backends/remote/remoteProcess';
import {
  encodeFrame,
  LineFrameDecoder,
  MAX_MESSAGE_BYTES,
  ProtocolViolationError,
  compareVersions,
} from '#/remote/protocol/index';
import {
  FS_GET_METADATA_METHOD,
  FS_READ_FILE_METHOD,
  INITIALIZE_METHOD,
  PING_METHOD,
  PROCESS_OUTPUT_METHOD,
  PROCESS_SIGNAL_METHOD,
  PROCESS_START_METHOD,
} from '#/remote/protocol/methods';
import {
  connectInProcess,
  connectSubprocess,
  createInProcessLoopback,
  createScriptedServer,
  RawClient,
  TEST_ENVIRONMENT,
  testInitializeResult,
  type InProcessLoopback,
  type ScriptedFrame,
} from './helpers/loopback';

function pushAll(decoder: LineFrameDecoder, chunks: Uint8Array[]): unknown[] {
  const frames: unknown[] = [];
  for (const chunk of chunks) frames.push(...decoder.push(chunk));
  return frames;
}

describe('executor environment', () => {
  it.each(['win32', 'darwin', 'linux'])('advertises Windows process lifecycle support only on Windows when running on %s', async (platform) => {
    const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    const hostProbe = vi.spyOn(environmentProbe, 'probeHostEnvironmentFromNode').mockResolvedValue({
      ...TEST_ENVIRONMENT,
      shellName: 'bash',
      pathClass: platform === 'win32' ? 'win32' : 'posix',
    });
    const shellProbe = vi.spyOn(loginShellPath, 'applyLoginShellPathFromNode').mockResolvedValue(undefined);
    try {
      const environment = await probeExecutorEnvironment();
      expect(environment.windowsProcessLifecycle).toBe(platform === 'win32' ? true : undefined);
    } finally {
      hostProbe.mockRestore();
      shellProbe.mockRestore();
      Object.defineProperty(process, 'platform', savedPlatform);
    }
  });
});

describe('NDJSON line framing', () => {
  it('assembles frames split across packets', () => {
    const decoder = new LineFrameDecoder();
    const encoded = encodeFrame({ hello: 'world' });
    const frames = pushAll(decoder, [encoded.subarray(0, 5), encoded.subarray(5, encoded.length - 2), encoded.subarray(encoded.length - 2)]);
    expect(frames).toEqual([{ hello: 'world' }]);
  });

  it('assembles multi-byte UTF-8 split across packets', () => {
    const decoder = new LineFrameDecoder();
    const encoded = encodeFrame({ text: '你好🙂' });
    const frames: unknown[] = [];
    for (let i = 0; i < encoded.length; i += 3) {
      frames.push(...decoder.push(encoded.subarray(i, i + 3)));
    }
    expect(frames).toEqual([{ text: '你好🙂' }]);
  });

  it('rejects a message over the 64MiB cap', () => {
    const decoder = new LineFrameDecoder();
    const big = Buffer.alloc(MAX_MESSAGE_BYTES + 1, 0x61);
    expect(() => decoder.push(big)).toThrow(ProtocolViolationError);
  });

  it('rejects an incomplete line that grows past the cap without a newline', () => {
    const decoder = new LineFrameDecoder();
    decoder.push(Buffer.alloc(MAX_MESSAGE_BYTES, 0x61));
    expect(() => decoder.push(Buffer.from('x'))).toThrow(ProtocolViolationError);
  });
});

describe('version comparison', () => {
  it('orders semver-ish version strings', () => {
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.1.0')).toBe(1);
    expect(compareVersions('0.1.0', '0.10.0')).toBe(-1);
    expect(compareVersions('1.0.0', '0.9.9')).toBe(1);
  });
});

describe('handshake', () => {
  it('disconnects when the peer sends bytes before the initialize response', async () => {
    await expect(
      connectSubprocess({ env: { EXEC_SERVER_BANNER: 'Welcome to the machine\n' } }),
    ).rejects.toThrow();
  });

  it('refuses an executor below MIN_EXECUTOR_VERSION with upgrade guidance', async () => {
    await expect(connectInProcess({ version: '0.0.1' })).rejects.toThrow(/below the minimum/);
  });

  it('accepts a Windows executor environment with the required process lifecycle', async () => {
    const { connection, loopback } = await connectInProcess({
      environment: { ...TEST_ENVIRONMENT, osKind: 'Windows', pathClass: 'win32', windowsProcessLifecycle: true },
    });
    expect(connection.environment.pathClass).toBe('win32');
    connection.close();
    await loopback.host.done;
  });

  it('refuses a Windows executor without the required process lifecycle', async () => {
    await expect(
      connectInProcess({
        environment: { ...TEST_ENVIRONMENT, osKind: 'Windows', pathClass: 'win32' },
      }),
    ).rejects.toThrow(/Windows executor does not support the required process lifecycle/);
  });

  it('refuses an unsupported executor path class', async () => {
    await expect(
      connectInProcess({
        environment: { ...TEST_ENVIRONMENT, pathClass: 'plan9' },
      }),
    ).rejects.toThrow(/unsupported path class plan9/);
  });

  it('fails pending calls when the connection drops', async () => {
    const pipe = createScriptedServer((frame, reply) => {
      if (frame.method === INITIALIZE_METHOD) {
        reply({ id: frame.id, result: testInitializeResult() });
      }
    });
    const connection = await RemoteExecConnection.connect(pipe, {
      clientName: 'test',
      clientVersion: '0.0.0',
    });
    const rejections: Promise<void>[] = [];
    for (let i = 0; i < 260; i += 1) {
      rejections.push(
        expect(connection.call(FS_READ_FILE_METHOD, { path: `/nope-${i}` })).rejects.toThrow(ConnectionClosedError),
      );
    }
    connection.close();
    await Promise.all(rejections);
  });
});

describe('peers that break the protocol', () => {
  const validEnvironment = TEST_ENVIRONMENT;

  it.each<readonly [string, unknown, RegExp]>([
    ['is not an object', 'ready', /initialize response must be an object/],
    ['has no executor version', { environment: validEnvironment }, /must carry executorVersion/],
    ['has an empty executor version', { executorVersion: '', environment: validEnvironment }, /must carry executorVersion/],
    ['has no environment', { executorVersion: '9.9.9', environment: null }, /must carry an environment object/],
    ['has no home directory', { executorVersion: '9.9.9', environment: { ...validEnvironment, homeDir: '' } }, /environment\.homeDir must be a non-empty string/],
    ['has a non-text temp directory', { executorVersion: '9.9.9', environment: { ...validEnvironment, tempDir: 1 } }, /environment\.tempDir must be a non-empty string/],
  ])('fails the connection attempt when the initialize answer %s', async (_label, result, message) => {
    const pipe = createScriptedServer((frame, reply) => {
      if (frame.method === INITIALIZE_METHOD) reply({ id: frame.id, result });
    });
    const end = vi.spyOn(pipe, 'end');
    const attempt = RemoteExecConnection.connect(pipe, { clientName: 'test', clientVersion: '0.0.0' });

    await expect(attempt).rejects.toMatchObject({ name: 'HandshakeError', message: expect.stringMatching(message) });
    expect(end).toHaveBeenCalled();
  });

  it('fails the connection attempt when the executor refuses to initialize', async () => {
    const pipe = createScriptedServer((frame, reply) => {
      reply({ id: frame.id, error: { code: -32603, message: 'executor is locked' } });
    });
    await expect(RemoteExecConnection.connect(pipe, { clientName: 'test', clientVersion: '0.0.0' }))
      .rejects.toThrow('executor is locked');
  });

  it.each<readonly [string, unknown, RegExp]>([
    ['a bare value', 42, /message must be a JSON object/],
    ['a method that is not text', { method: 7 }, /method must be a string/],
    ['a result without an id', { result: {} }, /response must carry an id/],
    ['a result with an id of the wrong type', { id: true, result: {} }, /id must be a string or number/],
    ['an error without an id', { error: { code: 1, message: 'x' } }, /error response must carry an id/],
    ['an error without a code', { id: 2, error: { message: 'x' } }, /error must carry a numeric code and a message/],
    ['a request of its own', { id: 9, method: 'fs/readFile', params: {} }, /unexpected server request fs\/readFile/],
    ['an unknown notification', { method: 'process/teleported' }, /unknown notification process\/teleported/],
  ])('drops the connection and fails waiting calls after the executor sends %s', async (_label, message, reason) => {
    const pipe = createScriptedServer((frame, reply) => {
      reply(frame.method === INITIALIZE_METHOD ? { id: frame.id, result: testInitializeResult() } : message);
    });
    const connection = await RemoteExecConnection.connect(pipe, { clientName: 'test', clientVersion: '0.0.0' });
    const closed = vi.fn();
    connection.onDidClose(closed);

    await expect(connection.call(FS_READ_FILE_METHOD, { path: '/x' })).rejects.toThrow(reason);
    expect(connection.closed).toBe(true);
    expect(closed).toHaveBeenCalledExactlyOnceWith(connection.closeReason);
    expect(connection.closeReason?.reason).toMatch(reason);

    const late = vi.fn();
    connection.onDidClose(late);
    expect(late).toHaveBeenCalledExactlyOnceWith(connection.closeReason);
    await expect(connection.call(FS_GET_METADATA_METHOD, { path: '/' })).rejects.toThrow(/connection is closed/);
  });

  it('drops the connection attempt when the executor talks before it is initialized', async () => {
    const pipe = createScriptedServer((_frame, reply) => {
      reply({ method: PROCESS_OUTPUT_METHOD, params: {} });
    });
    await expect(RemoteExecConnection.connect(pipe, { clientName: 'test', clientVersion: '0.0.0' }))
      .rejects.toThrow('received a message before the initialize response');
  });

  it('ignores an answer nobody is waiting for', async () => {
    const pipe = createScriptedServer((frame, reply) => {
      if (frame.method === INITIALIZE_METHOD) {
        reply({ id: frame.id, result: testInitializeResult() });
        return;
      }
      reply({ id: 'never-asked', result: { isDirectory: false } });
      reply({ id: frame.id, result: { isDirectory: true } });
    });
    const connection = await RemoteExecConnection.connect(pipe, { clientName: 'test', clientVersion: '0.0.0' });
    await expect(connection.call(FS_GET_METADATA_METHOD, { path: '/' })).resolves.toEqual({ isDirectory: true });
    expect(connection.closed).toBe(false);
    connection.close();
  });

  it.each<readonly [string, string, string]>([
    ['anything before initialize', '{"id":1,"method":"fs/readFile","params":{}}', 'expected initialize as the first message'],
    ['an initialize without a client name', '{"id":1,"method":"initialize","params":{}}', 'initialize params must carry clientName and clientVersion'],
    ['text that is not JSON', 'hello', 'protocol violation: '],
    ['a list instead of a message', '[]', 'message must be a JSON object'],
  ])('shuts the executor down without an answer when a client opens with %s', async (_label, line, reason) => {
    const loopback = createInProcessLoopback();
    const answers: Buffer[] = [];
    loopback.serverOutput.on('data', (chunk: Buffer) => { answers.push(chunk); });
    loopback.clientInput.write(`${line}\n`);
    await loopback.host.done;

    expect(answers).toEqual([]);
    expect(loopback.logs).toHaveLength(2);
    expect(loopback.logs[0]).toContain(reason);
    expect(loopback.logs[1]).toBe('shutdown: protocol violation');
  });

  it.each<readonly [string, (loopback: InProcessLoopback, raw: RawClient) => void, readonly string[]]>([
    ['sends an unknown notification', (_loopback, raw) => { raw.send({ method: 'process/forget' }); }, ['protocol violation: unexpected notification process/forget', 'shutdown: protocol violation']],
    ['answers a question it was never asked', (_loopback, raw) => { raw.send({ id: 5, result: {} }); }, ['protocol violation: server received a response message', 'shutdown: protocol violation']],
    ['loses its input', (loopback) => { loopback.clientInput.destroy(new Error('input gone')); }, ['stdin error: input gone', 'shutdown: stdin error']],
    ['stops reading', (loopback) => { loopback.serverOutput.destroy(new Error('output gone')); }, ['stdout error: output gone', 'shutdown: stdout error']],
  ])('ends the running commands of a client that %s', async (_label, breakConnection, logs) => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    await raw.handshake();
    raw.send({ id: 2, method: PROCESS_START_METHOD, params: { processId: 'p', argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'], cwd: process.cwd() } });
    const { pid } = (await raw.nextResponse(2))['result'] as { pid: number };

    breakConnection(loopback, raw);
    await loopback.host.done;

    expect(loopback.logs).toEqual(logs);
    await vi.waitFor(() => {
      expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    });
  });
});

describe('request call timeout', () => {
  it('times out a stalled exec call without killing the connection', async () => {
    const pipe = createScriptedServer((frame, reply) => {
      if (frame.method === INITIALIZE_METHOD) {
        reply({ id: frame.id, result: testInitializeResult() });
        return;
      }
      if (frame.method === FS_GET_METADATA_METHOD) {
        reply({ id: frame.id, result: { isDirectory: true } });
      }
    });
    const connection = await RemoteExecConnection.connect(pipe, {
      clientName: 'test',
      clientVersion: '0.0.0',
      requestCallTimeoutMs: 100,
    });
    const started = Date.now();
    const call = connection.call(PROCESS_START_METHOD, {
      processId: 'p1',
      argv: ['sleep', '1'],
      cwd: '/tmp',
    });
    await expect(call).rejects.toThrow(RequestTimeoutError);
    await expect(call).rejects.toThrow(/timed out after 100ms/);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(connection.closed).toBe(false);
    await expect(connection.call(FS_GET_METADATA_METHOD, { path: '/' })).resolves.toMatchObject({ isDirectory: true });
    connection.close();
  });

  it('cancels a process start that timed out, so the late spawn cannot go orphan', async () => {
    const seen: ScriptedFrame[] = [];
    const pipe = createScriptedServer((frame, reply) => {
      if (frame.method === INITIALIZE_METHOD) {
        reply({ id: frame.id, result: testInitializeResult() });
        return;
      }
      if (frame.method === FS_GET_METADATA_METHOD) {
        reply({ id: frame.id, result: { isDirectory: true } });
        return;
      }
      seen.push(frame);

      if (frame.method === PROCESS_SIGNAL_METHOD) {
        reply({ id: frame.id, result: {} });
      }
    });
    const connection = await RemoteExecConnection.connect(pipe, {
      clientName: 'test',
      clientVersion: '0.0.0',
      requestCallTimeoutMs: 100,
    });
    const processes = new RemoteProcessService(connection, '/tmp', '/bin/bash');
    await expect(processes.spawn('sleep', ['300'])).rejects.toThrow(RequestTimeoutError);

    await vi.waitFor(() => {
      const start = seen.find((frame) => frame.method === PROCESS_START_METHOD);
      const cancel = seen.find((frame) => frame.method === PROCESS_SIGNAL_METHOD);
      expect(start).toBeDefined();
      expect(cancel).toBeDefined();
      expect(cancel?.params).toMatchObject({
        processId: (start?.params as { processId: string }).processId,
        signal: 'terminate',
      });
    });
    expect(connection.closed).toBe(false);
    await expect(connection.call(FS_GET_METADATA_METHOD, { path: '/' })).resolves.toMatchObject({ isDirectory: true });
    connection.close();
  });
});

describe('initialize timeout default', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails as a handshake timeout when the executor passes the default window', async () => {
    vi.useFakeTimers();
    const pipe = createScriptedServer(() => {});
    const pending = RemoteExecConnection.connect(pipe, { clientName: 'test', clientVersion: '0.0.0' });
    const message = expect(pending).rejects.toThrow(/timed out after 10000ms/);
    const kind = expect(pending).rejects.toMatchObject({ name: 'HandshakeError', kind: 'timeout' });
    await vi.advanceTimersByTimeAsync(11_000);
    await message;
    await kind;
  });
});

describe('liveness heartbeat', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes the connection and fails pending calls when the pong does not arrive', async () => {
    vi.useFakeTimers();
    const pipe = createScriptedServer((frame, reply) => {
      if (frame.method === INITIALIZE_METHOD) {
        reply({ id: frame.id, result: testInitializeResult() });
      }
    });
    const connection = await RemoteExecConnection.connect(pipe, {
      clientName: 'test',
      clientVersion: '0.0.0',
      livenessIntervalMs: 100,
      livenessTimeoutMs: 50,
    });
    const stalled = connection.call(FS_READ_FILE_METHOD, { path: '/x' });
    const rejection = expect(stalled).rejects.toThrow(ConnectionClosedError);
    await vi.advanceTimersByTimeAsync(200);
    await rejection;
    expect(connection.closed).toBe(true);
    expect(connection.closeReason?.reason).toMatch(/liveness ping timed out/);
    expect(connection.closeReason?.kind).toBe('liveness');
  });
});

describe('liveness of a quiet connection', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<readonly [string, (id: number | undefined) => unknown, number]>([
    ['answers pings', (id) => ({ id, result: {} }), 5],
    ['is too old to know pings', (id) => ({ id, error: { code: -32601, message: 'unknown method ping' } }), 1],
    ['fails to answer a ping properly', (id) => ({ id, error: { code: -32603, message: 'busy' } }), 5],
  ])('stays connected while the executor %s', async (_label, answer, expectedPings) => {
    vi.useFakeTimers();
    let pings = 0;
    const pipe = createScriptedServer((frame, reply) => {
      if (frame.method === INITIALIZE_METHOD) {
        reply({ id: frame.id, result: testInitializeResult() });
        return;
      }
      if (frame.method === PING_METHOD) {
        pings += 1;
        reply(answer(frame.id));
      }
    });
    const connection = await RemoteExecConnection.connect(pipe, {
      clientName: 'test',
      clientVersion: '0.0.0',
      livenessIntervalMs: 100,
      livenessTimeoutMs: 50,
    });
    await vi.advanceTimersByTimeAsync(1_050);
    expect(connection.closed).toBe(false);
    expect(connection.closeReason).toBeUndefined();
    expect(pings).toBeGreaterThanOrEqual(expectedPings);
    expect(pings).toBeLessThanOrEqual(expectedPings * 2);
    connection.close();
  });
});

describe('notification dispatch', () => {
  function notificationScripting(script: (notify: (value: unknown) => void) => void): BytePipe {
    return createScriptedServer((frame, reply) => {
      if (frame.method === INITIALIZE_METHOD) {
        reply({ id: frame.id, result: testInitializeResult() });
        script((value: unknown) => {
          reply(value);
        });
        return;
      }
      if (frame.method === FS_GET_METADATA_METHOD) {
        reply({ id: frame.id, result: { isDirectory: true } });
      }
    });
  }

  async function settleDispatch(): Promise<void> {
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
  }

  it('contains a throwing notification handler instead of crashing the process', async () => {
    const pipe = notificationScripting((notify) => {
      notify({
        method: PROCESS_OUTPUT_METHOD,
        params: { processId: 'p1', seq: 1, stream: 'stdout', chunkBase64: Buffer.from('x').toString('base64') },
      });
    });
    const connection = await RemoteExecConnection.connect(pipe, { clientName: 'test', clientVersion: '0.0.0' });
    connection.onNotification(PROCESS_OUTPUT_METHOD, () => {
      throw new Error('boom');
    });
    await settleDispatch();
    expect(connection.closed).toBe(false);
    await expect(connection.call(FS_GET_METADATA_METHOD, { path: '/' })).resolves.toMatchObject({ isDirectory: true });
    connection.close();
  });
});
