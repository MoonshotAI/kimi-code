import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startDesktopBackend, type DesktopBackend } from '../../../src/backend/desktopBackend';

describe('desktop Bun backend', () => {
  let home: string;
  let backend: DesktopBackend;

  // Booting the backend loads the whole KAP server and binds a real socket, so
  // the suite carries its own bound instead of the Bun leg's 1000ms default,
  // like the other desktop suites that start a server.
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-desktop-backend-'));
    backend = await startDesktopBackend({
      homeDir: home,
      disableAuth: true,
      serverVersion: '0.0.0-test',
      identity: { productName: 'test-desktop', version: '0.0.0-test', platform: 'test' },
    });
  }, { timeout: 30_000 });

  afterAll(async () => {
    await backend.close();
    await rm(home, { recursive: true, force: true });
  }, { timeout: 30_000 });

  it('serves the KAP meta endpoint from the Bun process', async () => {
    const response = await fetch(`${backend.origin}/api/v1/meta`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { code: number; data?: unknown };
    expect(body.code).toBe(0);
    expect(body.data).toBeDefined();
  }, 30_000);
});
