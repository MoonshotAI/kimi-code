import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { runAcpServer } from '../src/start';

describe('runAcpServer', () => {
  let homeDir: string | undefined;

  afterEach(async () => {
    if (homeDir !== undefined) {
      await rm(homeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      homeDir = undefined;
    }
  });

  it('closes and returns once its abort signal fires, while the client still holds the connection open', async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-start-'));
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const shutdown = new AbortController();

    const running = runAcpServer({ homeDir, input, output, signal: shutdown.signal });
    shutdown.abort();

    await expect(running).resolves.toBeUndefined();
    input.destroy();
  });
});
