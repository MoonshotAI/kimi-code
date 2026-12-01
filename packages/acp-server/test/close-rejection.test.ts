import { describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';

import { ndJsonStream } from '@agentclientprotocol/sdk';
import { ISessionIndexMirror } from '@moonshot-ai/agent-core-v2';

import { runAcpServerWithStream } from '../src/start';

describe('acp-server close after the connection ends', () => {
  it(
    'handles a rejection from close() instead of leaving it unhandled',
    async () => {
      process.env['KIMI_CODE_WATCH'] ??= '0';
      const homeDir = await mkdtemp(join(tmpdir(), 'acp-close-rejection-'));

      const rejectingMirror = {
        _serviceBrand: undefined,
        record: () => {},
        pending: () => [],
        evict: async (): Promise<void> => {},
        drain: async (): Promise<void> => {
          throw new Error('drain exploded');
        },
      };

      const toAgent = new PassThrough();
      const toClient = new PassThrough();
      const stream = ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
      const server = await runAcpServerWithStream(stream, {
        homeDir,
        disableAuth: true,
        extraSeeds: [[ISessionIndexMirror, rejectingMirror]],
      });

      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        toAgent.end();
        toClient.end();
        await new Promise<void>((resolve) => setTimeout(resolve, 300));
        await server.close().catch(() => {});
        await new Promise<void>((resolve) => setTimeout(resolve, 100));

        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
        await server.close().catch(() => {});
        try {
          server.core.dispose();
        } catch {
          // already disposed by close()
        }
        await server.core.instantiation.disposeAsync().catch(() => {});
        for (let attempt = 0; attempt < 10; attempt += 1) {
          try {
            await rm(homeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
            break;
          } catch {
            await new Promise<void>((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
          }
        }
      }
    },
    30_000,
  );
});
