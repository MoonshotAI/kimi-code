import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { urlMetadataResponseSchema } from '../src/protocol/rest-url-metadata';
import { sharedAuthHeaders, sharedServer } from './helpers/sharedServer';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

describe('server-v2 /api/v1/url-metadata', () => {
  let upstream: Server;
  let upstreamBase: string;

  beforeEach(async () => {
    upstream = createServer((req, res) => {
      if (req.url === '/pr') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><head><meta property="og:title" content="Add link pills &amp; titles" /><meta property="og:site_name" content="Example" /><title>Fallback</title></head><body></body></html>');
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/pr' });
        res.end();
        return;
      }
      if (req.url === '/binary') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end('binary');
        return;
      }
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('<title>Not found</title>');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamBase = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => upstream.close((err) => err ? reject(err) : resolve()));
  });

  async function getJson(rawUrl: string): Promise<Envelope<unknown>> {
    const res = await fetch(`${sharedServer().base}/api/v1/url-metadata?url=${encodeURIComponent(rawUrl)}`, {
      headers: sharedAuthHeaders(),
    } as never);
    return (await res.json()) as Envelope<unknown>;
  }

  it('extracts page title metadata and follows redirects', async () => {
    const { code, data } = await getJson(`${upstreamBase}/redirect`);
    expect(code).toBe(0);
    const parsed = urlMetadataResponseSchema.parse(data);
    expect(parsed).toEqual({
      url: `${upstreamBase}/pr`,
      title: 'Add link pills & titles',
      site_name: 'Example',
    });
  });

  it('returns a null title for non-HTML content and upstream errors', async () => {
    const binary = await getJson(`${upstreamBase}/binary`);
    expect(binary.code).toBe(0);
    expect(urlMetadataResponseSchema.parse(binary.data).title).toBeNull();

    const missing = await getJson(`${upstreamBase}/missing`);
    expect(missing.code).toBe(0);
    expect(urlMetadataResponseSchema.parse(missing.data).title).toBeNull();
  });

  it('rejects invalid and non-http(s) URLs with 40001', async () => {
    expect((await getJson('not-a-url')).code).toBe(40001);
    expect((await getJson('file:///etc/passwd')).code).toBe(40001);
  });
});
