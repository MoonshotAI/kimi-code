import { describe, expect, it } from 'bun:test';

import { createApp } from '../../src/app';

const HOME = '/tmp/does-not-exist-home';
const URL_UNDER_TEST = 'http://127.0.0.1:3001/api/sessions';

async function call(headers: Record<string, string>, method: string): Promise<Response> {
  const app = await createApp({ homeDir: HOME });
  return app.fetch(new Request(URL_UNDER_TEST, { method, headers }));
}

describe('loopback-no-auth mode: host and origin validation', () => {
  it('rejects a state-changing request whose Host and Origin name a rebound domain', async () => {
    const res = await call(
      { host: 'rebind.example:3001', origin: 'http://rebind.example:3001' },
      'POST',
    );
    expect(res.status).toBe(403);
  });

  it('rejects a read whose Host names a rebound domain', async () => {
    const res = await call({ host: 'rebind.example:3001' }, 'GET');
    expect(res.status).toBe(403);
  });

  it('rejects a hostname that only looks like a loopback literal', async () => {
    for (const host of ['127.0.0.1.rebind.example:3001', 'localhost.rebind.example:3001']) {
      const res = await call({ host, origin: `http://${host}` }, 'POST');
      expect(res.status).toBe(403);
    }
  });

  it('rejects a malformed Host header', async () => {
    const res = await call({ host: '127.0.0.1:3001, rebind.example' }, 'GET');
    expect(res.status).toBe(403);
  });

  it('still rejects a cross-origin write that names the loopback host', async () => {
    const res = await call({ host: '127.0.0.1:3001', origin: 'http://evil.example' }, 'POST');
    expect(res.status).toBe(403);
  });

  it('allows loopback literals', async () => {
    for (const host of ['127.0.0.1:3001', 'localhost:3001', '[::1]:3001']) {
      const res = await call({ host, origin: `http://${host}` }, 'POST');
      expect(res.status).not.toBe(403);
    }
    const read = await call({ host: 'localhost:3001' }, 'GET');
    expect(read.status).toBe(200);
  });

  it('allows a non-browser client that sends neither origin nor host', async () => {
    const res = await call({}, 'POST');
    expect(res.status).not.toBe(403);
  });
});
