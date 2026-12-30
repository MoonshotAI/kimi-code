import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Detail {
  id: string;
  paths: { root_dir: string; outcome_dir?: string };
  outcome?: { id: string; name: string; path: string; kind: string; thread_id?: string; copied_from?: string }[];
}

let home: string;
let folder: string;
let server: RunningServer;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'kimi-kap-outcome-home-'));
  folder = mkdtempSync(join(tmpdir(), 'kimi-kap-outcome-ws-'));
  server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent' });
});

afterAll(async () => {
  try {
    await server.close();
  } finally {
    for (const dir of [home, folder]) rmSync(dir, { recursive: true, force: true });
  }
});

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`http://${server.host}:${server.port}/api/v1${path}`, {
    method,
    headers: { ...authHeaders(server), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function call<T>(method: string, path: string, body?: unknown): Promise<{ code: number; data: T }> {
  return (await request(method, path, body)).json() as Promise<{ code: number; data: T }>;
}

it('shows what is in the outcome folder, reads and deletes it through the file routes, and takes earlier pins over', async () => {
  const { data: created } = await call<Detail>('POST', '/projects', { name: 'Results', workspace_path: folder });
  const outcomeDir = created.paths.outcome_dir!;
  expect(outcomeDir).toBe(join(created.paths.root_dir, 'outcome'));
  expect(created.outcome).toEqual([]);

  writeFileSync(join(folder, 'report.md'), '# Report');
  const records = join(home, 'approvals', 'projects', created.id);
  mkdirSync(records, { recursive: true });
  const pins = [{ id: 'p1', threadId: 'thread-1', path: join(folder, 'report.md'), pinnedAt: 1000 }];
  writeFileSync(join(records, 'pinned-files.json'), JSON.stringify({ pins }));
  mkdirSync(join(outcomeDir, 'site 100%'));
  writeFileSync(join(outcomeDir, 'site 100%', 'index.html'), '<p>Hi</p>');

  const { data } = await call<Detail>('GET', `/projects/${created.id}`);
  expect(data.outcome).toMatchObject([
    { id: 'outcome:site 100%', kind: 'folder', child_count: 1 },
    { id: 'outcome:report.md', name: 'report.md', path: join(outcomeDir, 'report.md'), kind: 'file', thread_id: 'thread-1', copied_from: 'report.md', added_at: '1970-01-01T00:00:01.000Z' },
  ]);
  expect(data.outcome![0]).not.toHaveProperty('thread_id');

  const file = (id: string) => `/projects/${created.id}/files/${encodeURIComponent(id)}`;
  expect(await (await request('GET', `${file('outcome:report.md')}/content`)).text()).toBe('# Report');
  expect(await (await request('GET', `${file('outcome:site 100%')}/content?path=index.html`)).text()).toBe('<p>Hi</p>');
  expect((await call('GET', `${file('outcome:site 100%')}/entries`)).data).toMatchObject({ entries: [{ name: 'index.html' }] });
  expect((await request('GET', `${file('outcome:../project.json')}/content`)).status).toBeGreaterThanOrEqual(400);
  expect((await call('DELETE', file('outcome:../project.json'))).code).not.toBe(0);
  expect((await call('DELETE', file('outcome:site 100%'))).code).toBe(0);
  expect((await call('DELETE', file('outcome:report.md'))).code).toBe(0);
  expect((await call<Detail>('GET', `/projects/${created.id}`)).data.outcome).toEqual([]);
  expect(readFileSync(join(folder, 'report.md'), 'utf8')).toBe('# Report');

  writeFileSync(join(outcomeDir, 'last.md'), 'x');
  await call('DELETE', `/projects/${created.id}`);
  expect(existsSync(outcomeDir)).toBe(false);
});
