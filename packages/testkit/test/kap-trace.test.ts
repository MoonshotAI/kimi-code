import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { once } from 'node:events';

import { expect, test as base, vi } from 'vitest';
import { WebSocketServer } from 'ws';

import { KapClient, KapRest, KapTrace, writeKapReport } from '#/kap/index';
import { homeFixtures, type HomeFixtures } from '#/vitest/index';

const test = base.extend<HomeFixtures>(homeFixtures());

test('records independent request and response timelines even when two cases overlap', async ({ testHome }) => {
  const first = new KapTrace('first <case>', () => 'pass');
  const second = new KapTrace('second', () => 'fail');
  const make = (trace: KapTrace) => new KapRest('http://example.test', () => 'private-token', async () =>
    Response.json({ code: 0, request_id: 'r<script>', data: { status: 'done', text: 'private-answer' } }), undefined, trace);
  const [original] = await Promise.all([
    make(first).raw('/questions?secret=private-query', { method: 'POST', body: { prompt: 'private-text' } }),
    make(second).get('/answers'),
  ]);
  expect(await original.json()).toMatchObject({ data: { text: 'private-answer' } });
  const marker = join(testHome.root, 'existing.txt');
  await writeFile(marker, 'untouched');
  const page = await writeKapReport(testHome.root, [first, second]);
  const html = await readFile(page, 'utf8');
  expect(html).toContain('first &lt;case&gt; pass');
  expect(html).toContain('second fail');
  expect(html).toContain('r&lt;script&gt;');
  expect(html).not.toContain('private-');
  expect(html).not.toContain('<script>');
  expect(await readFile(marker, 'utf8')).toBe('untouched');
  const raw = await readFile(join(page, '..', 'cases.json'), 'utf8');
  expect(raw).not.toContain('private-');
  const cases = JSON.parse(raw) as { events: { label: string }[] }[];
  expect(cases.map(entry => entry.events.map(event => event.label))).toEqual([
    ['POST /questions', 'HTTP 200 POST /questions'],
    ['GET /answers', 'HTTP 200 GET /answers'],
  ]);
});

test('keeps the transport error and its request in the failed case', async () => {
  const trace = new KapTrace('offline');
  const rest = new KapRest('http://example.test', () => undefined, async () => {
    throw new Error('offline');
  }, undefined, trace);
  await expect(rest.get('/api/v1/meta')).rejects.toThrow('offline');
  expect((await trace.result()).events.map(event => event.label)).toEqual(['GET /api/v1/meta', 'GET /api/v1/meta failed']);
});

test('records opening, ping, pong and close per client and drains pending connections', async () => {
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', socket => socket.send(JSON.stringify({ type: 'ping' })));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No TCP port');
  const client = new KapClient({ origin: () => 'http://127.0.0.1:' + String(address.port), token: () => 'private-token' });
  const trace = new KapTrace('socket');
  client.trace = trace;
  try {
    const [a, b] = await Promise.all([client.connect(), client.connect()]);
    expect(a).not.toBe(b);
    await expect.poll(async () => (await trace.result()).events.filter(e => e.label === 'pong').length).toBe(2);
    const pending = client.connect();
    await client.closeSockets();
    expect((await pending).isClosed).toBe(true);
    const events = (await trace.result()).events;
    expect(events.filter(e => e.label === 'WS open')).toHaveLength(3);
    expect(events.filter(e => e.label === 'WS closed')).toHaveLength(3);
    expect(events).toContainEqual(expect.objectContaining({ direction: 'received', label: 'ping' }));
    expect(events).toContainEqual(expect.objectContaining({ direction: 'sent', label: 'pong' }));
    expect(JSON.stringify(events)).not.toContain('private-token');
  } finally {
    await client.closeSockets();
    sockets.close();
    server.close();
  }
});

test('uploads named bytes with expiry, sends authentication, then deletes by file id', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 0, data: { id: 'f1', media_type: 'image/png', size: 3 } }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { deleted: true } }));
  vi.stubGlobal('fetch', fetcher);
  const client = new KapClient({ origin: () => 'http://example.test', token: () => 'tok' });
  const file = await client.uploadFile('tiny.png', new Uint8Array([1, 2, 3]), 'image/png', 60);
  expect(await client.deleteFile(file.id)).toEqual({ deleted: true });
  const [[url, request], [deletion, init]] = fetcher.mock.calls as [[string, RequestInit], [string, RequestInit]];
  expect([url, request.method, deletion, init.method]).toEqual(['http://example.test/api/v1/files', 'POST', 'http://example.test/api/v1/files/f1', 'DELETE']);
  expect(request.headers).toEqual({ authorization: 'Bearer tok' });
  const form = request.body;
  if (!(form instanceof FormData)) throw new Error('Upload was not multipart');
  expect(form.get('name')).toBe('tiny.png');
  expect(form.get('expires_in_sec')).toBe('60');
  const part = form.get('file');
  if (!(part instanceof Blob)) throw new Error('Missing uploaded file');
  expect(part.type).toBe('image/png');
  expect(await part.bytes()).toEqual(new Uint8Array([1, 2, 3]));
});

test('sends the session action suffixes and preserves the compaction error envelope', async () => {
  const requests: { method: string; path: string; body: unknown }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    requests.push({ method: request.method, path, body: await request.json() });
    if (path.endsWith(':compact')) return Response.json({ code: 40910, msg: 'No prefix', request_id: 'req_empty', data: null });
    return Response.json({ code: 0, data: { id: 'forked' } });
  };
  vi.stubGlobal('fetch', fetcher);
  const client = new KapClient({ origin: () => 'http://example.test', token: () => 'tok' });
  const fork = { title: 'Fork title', metadata: { child: true } };
  expect((await client.fork('parent', fork)).id).toBe('forked');
  await expect(client.compact('parent', '  decisions  ')).rejects.toMatchObject({
    code: 40910, body: { request_id: 'req_empty', data: null, msg: 'No prefix' },
  });
  await client.undo('parent', 't1', 'main');
  await client.cancel('parent', { includeBackground: true });
  await client.answer('parent', 'q1', { kind: 'question', dismissed: true });
  expect(requests).toEqual([
    { method: 'POST', path: '/api/v1/sessions/parent:fork', body: fork },
    { method: 'POST', path: '/api/v1/sessions/parent:compact', body: { instruction: '  decisions  ' } },
    { method: 'POST', path: '/api/v1/sessions/parent:undo', body: { turn_id: 't1', agent_id: 'main' } },
    { method: 'POST', path: '/api/v1/sessions/parent:cancel', body: { include_background: true } },
    { method: 'POST', path: '/api/v1/sessions/parent/interactions/q1', body: { kind: 'question', dismissed: true } },
  ]);
});
