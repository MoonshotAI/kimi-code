import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createOriginHook,
  isOriginAllowed,
  originHost,
  parseCorsOrigins,
} from '../src/middleware/origin';

describe('originHost', () => {
  it('returns the host for a valid origin', () => {
    expect(originHost('https://foo.example.com')).toBe('foo.example.com');
  });

  it('drops the default port', () => {
    expect(originHost('http://localhost:80')).toBe('localhost');
  });

  it('keeps a non-default port', () => {
    expect(originHost('http://127.0.0.1:58627')).toBe('127.0.0.1:58627');
  });

  it('returns undefined for a missing origin', () => {
    expect(originHost(undefined)).toBeUndefined();
  });

  it('returns undefined for a malformed origin', () => {
    expect(originHost('not a url')).toBeUndefined();
  });

  it('returns undefined for null, non-http(s) schemes, and non-origin URL forms', () => {
    expect(originHost('null')).toBeUndefined();
    expect(originHost('app://renderer')).toBeUndefined();
    expect(originHost('file://127.0.0.1')).toBeUndefined();
    expect(originHost('https://localhost/path')).toBeUndefined();
    expect(originHost('https://localhost/')).toBeUndefined();
    expect(originHost('https://user@localhost')).toBeUndefined();
  });
});

describe('isOriginAllowed', () => {
  it('allows same-origin', () => {
    expect(isOriginAllowed('http://localhost:80', 'localhost:80', [])).toBe(true);
  });

  it('denies cross-origin that is not whitelisted', () => {
    expect(isOriginAllowed('http://evil.example.test', 'localhost:80', [])).toBe(false);
  });

  it('allows cross-origin that is whitelisted', () => {
    expect(isOriginAllowed('https://foo.example.com', 'localhost:80', ['https://foo.example.com'])).toBe(true);
  });

  it('allows a whitelisted custom-scheme origin such as app://renderer', () => {
    expect(isOriginAllowed('app://renderer', '127.0.0.1:58627', ['app://renderer'])).toBe(true);
    expect(isOriginAllowed('app://renderer', '127.0.0.1:58627', [])).toBe(false);
    expect(
      isOriginAllowed('app://renderer/index.html', '127.0.0.1:58627', [
        'app://renderer',
        'app://renderer/index.html',
      ]),
    ).toBe(false);
  });

  it('allows an absent origin', () => {
    expect(isOriginAllowed(undefined, 'localhost:80', [])).toBe(true);
  });

  it('denies a malformed origin', () => {
    expect(isOriginAllowed('not a url', 'h', [])).toBe(false);
    expect(isOriginAllowed('', 'localhost:80', [])).toBe(false);
  });

  it('denies null, non-http(s) loopback spoofing, and non-origin URL forms', () => {
    expect(isOriginAllowed('null', 'localhost:80', [])).toBe(false);
    expect(isOriginAllowed('null', 'localhost:80', ['null'])).toBe(false);
    expect(isOriginAllowed('file://localhost', 'localhost:80', [])).toBe(false);
    expect(isOriginAllowed('file://127.0.0.1', '127.0.0.1:58627', [])).toBe(false);
    expect(isOriginAllowed('custom://localhost', 'localhost:80', [])).toBe(false);
    expect(isOriginAllowed('ws://localhost:80', 'localhost:80', [])).toBe(false);
    expect(isOriginAllowed('https://localhost/path', 'localhost:443', [])).toBe(false);
    expect(isOriginAllowed('https://localhost/', 'localhost:443', [])).toBe(false);
    expect(isOriginAllowed('https://user@localhost', 'localhost:443', [])).toBe(false);
    expect(isOriginAllowed('https://localhost?x=1', 'localhost:443', [])).toBe(false);
    expect(isOriginAllowed('https://localhost#frag', 'localhost:443', [])).toBe(false);
  });

  it('treats localhost origin vs 127.0.0.1 host as same-origin (dev proxy)', () => {
    expect(isOriginAllowed('http://localhost:5175', '127.0.0.1:58627', [])).toBe(true);
  });

  it('treats 127.0.0.1 origin vs localhost host as same-origin', () => {
    expect(isOriginAllowed('http://127.0.0.1:5175', 'localhost:58627', [])).toBe(true);
  });

  it('treats [::1] origin vs localhost host as same-origin (IPv6 loopback)', () => {
    expect(isOriginAllowed('http://[::1]:5175', 'localhost:58627', [])).toBe(true);
  });

  it('does not widen to a public host even when the origin is loopback', () => {
    expect(isOriginAllowed('http://localhost:5175', 'example.com:80', [])).toBe(false);
  });
});

describe('parseCorsOrigins', () => {
  it('splits, trims, and drops empties', () => {
    expect(
      parseCorsOrigins({
        KIMI_CODE_CORS_ORIGINS: ' https://a.example.com, https://b.example.com, ',
      }),
    ).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('returns [] when unset', () => {
    expect(parseCorsOrigins({})).toEqual([]);
  });
});

describe('createOriginHook (onRequest hook)', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify();
    app.addHook(
      'onRequest',
      createOriginHook({ allowedOrigins: ['https://foo.example.com', 'app://renderer'] }),
    );
    app.get('/api/v1/probe', async () => ({ ok: true }));
    app.options('/api/v1/probe', async () => ({ ok: true }));
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('echoes CORS headers for a same-origin request', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/probe',
      headers: { origin: 'http://localhost:80', host: 'localhost:80' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:80');
  });

  it('echoes the whitelisted cross-origin and short-circuits OPTIONS to 204', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/probe',
      headers: { origin: 'https://foo.example.com', host: 'localhost:80' },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://foo.example.com');
    expect(res.headers['access-control-allow-methods']).toBe(
      'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    );
  });

  it('withholds CORS headers for a non-whitelisted cross-origin', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/probe',
      headers: { origin: 'http://evil.example.test', host: 'localhost:80' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('returns 204 without CORS headers for a non-whitelisted OPTIONS', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/probe',
      headers: { origin: 'http://evil.example.test', host: 'localhost:80' },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('emits no CORS headers when Origin is absent', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/probe',
      headers: { host: 'localhost:80' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('echoes CORS headers for the whitelisted desktop app://renderer origin', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/probe',
      headers: { origin: 'app://renderer', host: '127.0.0.1:58627' },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('app://renderer');
  });

  it.each(['null', 'not a url', 'file://127.0.0.1', 'http://localhost:80/path'])(
    'withholds CORS headers for invalid Origin %s',
    async (origin) => {
      const getRes = await app.inject({
        method: 'GET',
        url: '/api/v1/probe',
        headers: { origin, host: 'localhost:80' },
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.headers['access-control-allow-origin']).toBeUndefined();

      const optionsRes = await app.inject({
        method: 'OPTIONS',
        url: '/api/v1/probe',
        headers: { origin, host: 'localhost:80' },
      });
      expect(optionsRes.statusCode).toBe(204);
      expect(optionsRes.headers['access-control-allow-origin']).toBeUndefined();
    },
  );

  it('reflects Access-Control-Request-Headers in Allow-Headers for an allowed origin', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/probe',
      headers: {
        origin: 'https://foo.example.com',
        host: 'localhost:80',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'x-request-id, x-kimi-client-version, authorization',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://foo.example.com');
    expect(res.headers['access-control-allow-headers']).toBe(
      'x-request-id, x-kimi-client-version, authorization',
    );
  });

  it('falls back to CORS_ALLOW_HEADERS for non-preflight responses', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/probe',
      headers: { origin: 'https://foo.example.com', host: 'localhost:80' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-headers']).toBe(
      'Content-Type, Authorization, X-Kimi-Client-Id, X-Kimi-Client-Name, X-Kimi-Client-Version, X-Kimi-Client-Ui-Mode',
    );
  });
});
