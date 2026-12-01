import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RemoteExecConnection } from '#/remote/client/connection';
import { RequestTimeoutError } from '#/remote/protocol/errors';
import {
  MAX_IN_FLIGHT_CONTROL_CALLS,
  PROCESS_WRITE_METHOD,
} from '#/remote/protocol/methods';
import { ProcessManager } from '#/remote/server/processManager';
import type { HostProcessService } from '#/os/backends/host/hostProcessService';
import type { IHostProcess } from '#/os/interface/hostProcess';

import {
  createInProcessLoopback,
  createScriptedServer,
  RawClient,
  testInitializeResult,
} from './helpers/loopback';

describe('control channel budget', () => {
  it('refuses a control call that would exceed the control concurrency budget', async () => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    await raw.handshake();

    const ids = Array.from({ length: MAX_IN_FLIGHT_CONTROL_CALLS + 1 }, (_, index) => index + 10);
    raw.sendRaw(`${ids.map((id) => JSON.stringify({ id, method: 'ping', params: {} })).join('\n')}\n`);

    const responses = await Promise.all(ids.map(async (id) => raw.nextResponse(id, 10_000)));
    const rejected = responses.filter((frame) => frame['error'] !== undefined);

    expect(rejected).toHaveLength(1);
    expect(String((rejected[0]?.['error'] as { message?: string } | undefined)?.message)).toContain(
      'control channel budget exceeded',
    );
    loopback.clientInput.end();
    await loopback.host.done;
  });

  it('refuses a control call that would exceed the control byte budget', async () => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    await raw.handshake();

    raw.send({
      id: 99,
      method: PROCESS_WRITE_METHOD,
      params: { processId: 'unknown', chunkBase64: 'A'.repeat(17 * 1024 * 1024) },
    });

    const response = await raw.nextResponse(99, 20_000);
    expect(response['error']).toMatchObject({ message: 'control channel budget exceeded' });
    loopback.clientInput.end();
    await loopback.host.done;
  }, 30_000);
});

describe('process write drain', () => {
  it('gives up waiting for stdin backpressure instead of hanging forever', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'process-manager-drain-'));
    try {
      const stdin = new EventEmitter() as EventEmitter & {
        write: (chunk: Buffer) => boolean;
        end: () => void;
      };
      stdin.write = () => false;
      stdin.end = () => {};
      const stream = (): EventEmitter => {
        const emitter = new EventEmitter() as EventEmitter & { pause: () => void; resume: () => void };
        emitter.pause = () => {};
        emitter.resume = () => {};
        return emitter;
      };
      const child = {
        _serviceBrand: undefined,
        pid: 4242,
        exitCode: null,
        stdin,
        stdout: stream(),
        stderr: stream(),
        wait: () => new Promise<number>(() => {}),
        kill: async () => {},
        dispose: () => {},
      } as unknown as IHostProcess;
      const host = {
        spawn: async () => child,
      } as unknown as HostProcessService;
      const manager = new ProcessManager(() => {}, host, { stdinDrainTimeoutMs: 50 });

      await manager.start({
        processId: 'stalled',
        argv: ['does-not-matter'],
        cwd,
      });

      await manager.write({
        processId: 'stalled',
        chunkBase64: Buffer.from('payload').toString('base64'),
      });

      manager.dispose();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 5_000);
});

describe('client process/write timeout', () => {
  it('fails a process/write request that is never answered', async () => {
    const pipe = createScriptedServer((frame, reply) => {
      if (frame.method === 'initialize') reply({ id: frame.id, result: testInitializeResult() });
    });
    const connection = await RemoteExecConnection.connect(pipe, {
      clientName: 'remote-exec-test',
      clientVersion: '0.0.0',
      processWriteTimeoutMs: 50,
    });

    await expect(
      connection.call(PROCESS_WRITE_METHOD, { processId: 'p1', chunkBase64: '' }),
    ).rejects.toBeInstanceOf(RequestTimeoutError);

    connection.close();
  }, 5_000);
});
