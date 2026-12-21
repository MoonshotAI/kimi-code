import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';

import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend<HomeFixtures>(homeFixtures());

test('the v1 runner reports an unavailable supplied server instead of skipping the cases', { timeout: 90_000 }, async ({ testHome }) => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.method + ' ' + request.url);
    response.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 50001, msg: 'offline' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Missing probe port');
    const reportDir = join(testHome.root, 'reports');
    const child = spawn(process.execPath, [join(import.meta.dirname, 'run-v1.mjs')], {
      cwd: testHome.workspace,
      env: { ...process.env, KIMI_SERVER_URL: 'http://127.0.0.1:' + String(address.port), KIMI_SERVER_E2E_REPORT_DIR: reportDir },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 75_000,
    });
    const [out, err, [code]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')]);
    const diagnostics = out + err;
    expect(code, diagnostics).toBe(1);
    expect(requests, diagnostics).toContain('GET /api/v1/meta');
    const runs = await readdir(reportDir);
    expect(runs).toHaveLength(1);
    const run = join(reportDir, runs[0]!);
    const cases = JSON.parse(await readFile(join(run, 'cases.json'), 'utf8')) as { outcome: string; events: { label: string }[] }[];
    expect(cases.length).toBeGreaterThan(0);
    expect(cases).toHaveLength(requests.length);
    for (const item of cases) {
      expect(item.outcome).toBe('fail');
      expect(item.events.map(event => event.label)).toEqual(['GET /api/v1/meta', 'HTTP 503 GET /api/v1/meta']);
    }
    expect(await readFile(join(run, 'index.html'), 'utf8')).toContain('HTTP 503 GET /api/v1/meta');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
