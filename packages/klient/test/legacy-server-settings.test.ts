import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

it('runs the legacy live suites against the server and report directory the developer supplies', async () => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method ?? ''} ${request.url ?? ''}`);
    response.writeHead(503).end();
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the probe server has no TCP port');
  const reportDir = await mkdtemp(join(tmpdir(), 'klient-legacy-report-'));
  try {
    const vitest = fileURLToPath(new URL('vitest.mjs', import.meta.resolve('vitest/package.json')));
    const child = spawn(process.execPath, [vitest, 'run', 'test/e2e/legacy/client.test.ts'], {
      cwd: resolve(import.meta.dirname, '..'),
      env: { ...process.env, KIMI_SERVER_URL: `http://127.0.0.1:${String(address.port)}`, KIMI_SERVER_E2E_REPORT_DIR: reportDir },
    });
    const [stdout, stderr, [code]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')]);

    expect(code, stdout + stderr).toBe(0);
    expect(requests).toContain('GET /api/v1/meta');
    expect((await readdir(reportDir)).filter((name) => name.startsWith('events-'))).not.toEqual([]);
  } finally {
    await new Promise<void>((closed) => server.close(() => closed()));
    await rm(reportDir, { recursive: true, force: true });
  }
});
