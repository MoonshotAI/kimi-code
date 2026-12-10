import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HostFileSystem } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostFsService';
import { FS_BINARY_SAMPLE_BYTES } from '@moonshot-ai/agent-core-v2/_base/utils/fileMeta';

import { type RunningServer, startServer } from '../src/start';
import { MEDIA_PREVIEW_CHUNK_BYTES, MEDIA_PREVIEW_GRANT_TTL_MS } from '../src/services/auth/mediaPreviewGrants';
import { redactMediaPreviewToken } from '../src/requestLogging';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

describe('server-v2 /api/v1 bearer auth', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-auth-middleware-'));
    server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent' });
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  it('allows healthz without a token', async () => {
    const res = await server!.app.inject({ method: 'GET', url: '/api/v1/healthz' });
    expect(res.statusCode).toBe(200);
  });

  it('rejects /api/v1/auth without a token with 40101', async () => {
    const res = await server!.app.inject({ method: 'GET', url: '/api/v1/auth' });
    expect(res.statusCode).toBe(401);
    const body = res.json() as Record<string, unknown>;
    expect(body['code']).toBe(40101);
  });

  it('rejects /api/v1/auth with a wrong token', async () => {
    const res = await server!.app.inject({
      method: 'GET',
      url: '/api/v1/auth',
      headers: { authorization: 'Bearer wrong-token' },
    });
    expect(res.statusCode).toBe(401);
    const body = res.json() as Record<string, unknown>;
    expect(body['code']).toBe(40101);
  });

  it('accepts /api/v1/auth with the persistent token', async () => {
    const token = server!.authTokenService.getToken();
    const res = await server!.app.inject({
      method: 'GET',
      url: '/api/v1/auth',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(body['code']).toBe(0);
  });

  it('requires auth for /openapi.json', async () => {
    const res = await server!.app.inject({ method: 'GET', url: '/openapi.json' });
    expect(res.statusCode).toBe(401);
  });

  it('streams an authorized file by range and revokes its scoped media URL', async () => {
    const path = join(home!, 'sample #1.mp4');
    await writeFile(path, Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));
    const target = `/api/v1/fs:content?${new URLSearchParams({ path }).toString()}`;
    const headers = { authorization: `Bearer ${server!.authTokenService.getToken()}` };
    const unauthenticated = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', payload: { target } });
    expect(unauthenticated.statusCode).toBe(401);
    const created = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target } });
    expect(created.statusCode).toBe(200);
    const grant = created.json().data as { token: string; target: string; size: number; mime: string };
    expect(grant.size).toBe(8);
    expect(grant.mime).toBe('video/mp4');
    expect(grant.token).not.toBe(server!.authTokenService.getToken());
    const url = `/api/v1${grant.target}`;
    const streamed = await server!.app.inject({ method: 'GET', url, headers: { range: 'bytes=2-5' } });
    expect(streamed.statusCode).toBe(206);
    expect(streamed.headers['content-range']).toBe('bytes 2-5/8');
    expect(streamed.headers['cache-control']).toBe('no-store');
    expect(streamed.headers['content-type']).toBe('video/mp4');
    expect(streamed.headers['content-security-policy']).toContain('sandbox');
    expect(streamed.rawPayload).toEqual(Buffer.from([2, 3, 4, 5]));
    expect(redactMediaPreviewToken(url)).not.toContain(grant.token);

    for (const changed of [
      `${url}&environment_id=other`,
      url.replace('sample', 'different'),
      `${url}&path=${encodeURIComponent(path)}`,
      `${url}&media_preview_token=${grant.token}`,
      `/api/v1/auth?media_preview_token=${grant.token}`,
      url.replace(grant.token, '0'.repeat(64)),
    ]) {
      expect((await server!.app.inject({ method: 'GET', url: changed })).statusCode).toBe(401);
    }
    expect((await server!.app.inject({ method: 'PUT', url, payload: 'changed' })).statusCode).toBe(401);
    expect((await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants/revoke', payload: { token: grant.token } })).statusCode).toBe(401);
    expect((await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants/revoke', headers, payload: { token: grant.token } })).statusCode).toBe(200);
    expect((await server!.app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });

  it.each(['local', 'other'])('rejects retired environment selector %s when granting host media access', async (environmentId) => {
    const path = join(home!, 'environment-selector.mp4');
    await writeFile(path, Buffer.from([0, 1, 2, 3]));
    const target = `/api/v1/fs:content?${new URLSearchParams({ path, environment_id: environmentId }).toString()}`;
    const headers = { authorization: `Bearer ${server!.authTokenService.getToken()}` };
    const result = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target } });
    expect(result.statusCode).toBe(400);
    expect(result.json().code).toBe(40001);
  });

  it.each(['host', 'session'])('creates a %s media grant without reading the file beyond its MIME sample', async (source) => {
    const name = `grant-budget-${source}.mp4`;
    const path = join(home!, name);
    const size = 12 * 1024 * 1024;
    await writeFile(path, Buffer.alloc(size));
    const headers = { authorization: `Bearer ${server!.authTokenService.getToken()}` };
    const session = await server!.app.inject({ method: 'POST', url: '/api/v1/sessions', headers, payload: { metadata: { cwd: home } } });
    const sessionId = session.json().data.id as string;
    const target = source === 'host'
      ? `/api/v1/fs:content?path=${encodeURIComponent(path)}`
      : `/api/v1/sessions/${sessionId}/fs/${name}:download`;
    const reads = vi.spyOn(HostFileSystem.prototype, 'readBytes');
    try {
      const created = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target } });
      expect(created.statusCode).toBe(200);
      expect(created.json().data).toMatchObject({ size, mime: 'video/mp4' });
      const mediaReads = reads.mock.calls.filter(([file]) => file.endsWith(name));
      expect(mediaReads.map(([, length, offset]) => ({ length, offset: offset ?? 0 }))).toEqual([
        { length: FS_BINARY_SAMPLE_BYTES, offset: 0 },
      ]);
    } finally {
      reads.mockRestore();
    }
  });

  it('keeps the session download permission boundary and rejects expired media grants', async () => {
    const path = join(home!, 'recording.wav');
    await writeFile(path, Buffer.from([0, 1, 2, 3]));
    const headers = { authorization: `Bearer ${server!.authTokenService.getToken()}` };
    const session = await server!.app.inject({ method: 'POST', url: '/api/v1/sessions', headers, payload: { metadata: { cwd: home } } });
    const sessionId = session.json().data.id as string;
    const target = `/api/v1/sessions/${sessionId}/fs/recording.wav:download`;
    const created = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target } });
    expect(created.statusCode).toBe(200);
    const grant = created.json().data as { token: string; target: string; mime: string };
    expect(grant.mime).toBe('audio/wav');
    expect((await server!.app.inject({ method: 'GET', url: `/api/v1${grant.target}`, headers: { range: 'bytes=1-2' } })).rawPayload).toEqual(Buffer.from([1, 2]));
    const escape = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target: `/api/v1/sessions/${sessionId}/fs/%2e%2e%2foutside.wav:download` } });
    expect(escape.statusCode).toBeGreaterThanOrEqual(400);
    for (const invalid of ['/api/v1/auth', '/api/v1/fs:content?path=x&unexpected=true', '//example.test/api/v1/fs:content', '/api/v1/healthz']) {
      expect((await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target: invalid } })).statusCode).toBe(400);
    }
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + MEDIA_PREVIEW_GRANT_TTL_MS / 2);
    try {
      expect((await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants/renew', headers, payload: { token: grant.token } })).statusCode).toBe(200);
      clock.mockReturnValue(now + MEDIA_PREVIEW_GRANT_TTL_MS + 1);
      expect((await server!.app.inject({ method: 'GET', url: `/api/v1${grant.target}` })).statusCode).toBe(206);
      clock.mockReturnValue(now + 2 * MEDIA_PREVIEW_GRANT_TTL_MS + 2);
      expect((await server!.app.inject({ method: 'GET', url: `/api/v1${grant.target}` })).statusCode).toBe(401);
      expect((await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants/renew', headers, payload: { token: grant.token } })).statusCode).toBe(410);
    } finally {
      clock.mockRestore();
    }
  });


  it('bounds native media ranges without changing original download responses', async () => {
    const path = join(home!, 'large.mp4');
    const bytes = Buffer.alloc(MEDIA_PREVIEW_CHUNK_BYTES + 12, 3);
    await writeFile(path, bytes);
    const target = `/api/v1/fs:content?path=${encodeURIComponent(path)}`;
    const headers = { authorization: `Bearer ${server!.authTokenService.getToken()}` };
    const created = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target } });
    const grant = created.json().data as { target: string; size: number };
    expect(grant.size).toBe(bytes.length);
    const first = await server!.app.inject({ method: 'GET', url: `/api/v1${grant.target}`, headers: { range: 'bytes=0-' } });
    expect(first.statusCode).toBe(206);
    expect(first.rawPayload.length).toBe(MEDIA_PREVIEW_CHUNK_BYTES);
    expect(first.headers['content-range']).toBe(`bytes 0-${String(MEDIA_PREVIEW_CHUNK_BYTES - 1)}/${String(bytes.length)}`);
    const tail = await server!.app.inject({ method: 'GET', url: `/api/v1${grant.target}`, headers: { range: `bytes=${String(MEDIA_PREVIEW_CHUNK_BYTES)}-` } });
    expect(tail.rawPayload.length).toBe(12);
    for (const range of ['bytes=999999999-', 'bytes=5-2', 'bytes=abc-def', 'bytes=0-1,4-5', 'bytes=2oops-3']) {
      const invalid = await server!.app.inject({ method: 'GET', url: `/api/v1${grant.target}`, headers: { range } });
      expect(invalid.statusCode).toBe(416);
      expect(invalid.headers['content-range']).toBe(`bytes */${String(bytes.length)}`);
      expect(invalid.rawPayload.length).toBe(0);
    }
    const original = await server!.app.inject({ method: 'GET', url: target, headers });
    expect(original.statusCode).toBe(200);
    expect(original.rawPayload.equals(bytes)).toBe(true);
  });


  it.each([0, 8])('keeps media reads bounded when a %i-byte file grows after opening', async (initialSize) => {
    const path = join(home!, `growing-${String(initialSize)}.mp4`);
    await writeFile(path, Buffer.alloc(initialSize));
    const target = `/api/v1/fs:content?path=${encodeURIComponent(path)}`;
    const headers = { authorization: `Bearer ${server!.authTokenService.getToken()}` };
    const created = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target } });
    expect(created.statusCode).toBe(200);
    const grant = created.json().data as { target: string; size: number };
    expect(grant.size).toBe(initialSize);
    const bytes = Buffer.alloc(MEDIA_PREVIEW_CHUNK_BYTES * 3, 7);
    await writeFile(path, bytes);
    const url = `/api/v1${grant.target}`;
    const first = await server!.app.inject({ method: 'GET', url });
    expect(first.statusCode).toBe(206);
    expect(first.rawPayload.length).toBe(MEDIA_PREVIEW_CHUNK_BYTES);
    expect(first.headers['content-range']).toBe(`bytes 0-${String(MEDIA_PREVIEW_CHUNK_BYTES - 1)}/${String(bytes.length)}`);
    const requested = await server!.app.inject({ method: 'GET', url, headers: { range: 'bytes=0-' } });
    expect(requested.statusCode).toBe(initialSize === 0 ? 416 : 206);
    expect(requested.rawPayload.length).toBe(initialSize);
    const original = await server!.app.inject({ method: 'GET', url: target, headers });
    expect(original.statusCode).toBe(200);
    expect(original.rawPayload.equals(bytes)).toBe(true);
  });


  it.each(['host', 'session'])('rejects a range beyond a shortened %s media file instead of returning the whole file', async (source) => {
    const path = join(home!, `shrinking-${source}.mp4`);
    await writeFile(path, Buffer.alloc(MEDIA_PREVIEW_CHUNK_BYTES * 3));
    const headers = { authorization: `Bearer ${server!.authTokenService.getToken()}` };
    const session = await server!.app.inject({ method: 'POST', url: '/api/v1/sessions', headers, payload: { metadata: { cwd: home } } });
    const sessionId = session.json().data.id as string;
    const target = source === 'host'
      ? `/api/v1/fs:content?path=${encodeURIComponent(path)}`
      : `/api/v1/sessions/${sessionId}/fs/shrinking-session.mp4:download`;
    const created = await server!.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', headers, payload: { target } });
    expect(created.statusCode).toBe(200);
    const grant = created.json().data as { target: string };
    const bytes = Buffer.alloc(MEDIA_PREVIEW_CHUNK_BYTES + 1024, 9);
    await writeFile(path, bytes);
    const response = await server!.app.inject({ method: 'GET', url: `/api/v1${grant.target}`, headers: { range: `bytes=${String(MEDIA_PREVIEW_CHUNK_BYTES * 2)}-` } });
    expect(response.statusCode).toBe(416);
    expect(response.headers['content-range']).toBe(`bytes */${String(bytes.length)}`);
    expect(response.rawPayload.length).toBe(0);
    const original = await server!.app.inject({ method: 'GET', url: target, headers });
    expect(original.statusCode).toBe(200);
    expect(original.rawPayload.equals(bytes)).toBe(true);
  });

  it('bounds granted media reads while preserving anonymous downloads when bearer authentication is disabled', async () => {
    const anonymousHome = await mkdtemp(join(tmpdir(), 'kimi-media-no-auth-'));
    const anonymousServer = await startServer({
      hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0,
      homeDir: anonymousHome, logLevel: 'silent', disableAuth: true, skipInstanceRegistry: true,
    });
    try {
      const path = join(anonymousHome, 'clip.mp4');
      const bytes = Buffer.alloc(MEDIA_PREVIEW_CHUNK_BYTES + 16, 3);
      await writeFile(path, bytes);
      const target = `/api/v1/fs:content?path=${encodeURIComponent(path)}`;
      const issued = await anonymousServer.app.inject({ method: 'POST', url: '/api/v1/media-preview-grants', payload: { target } });
      expect(issued.statusCode).toBe(200);
      const grant = issued.json().data as { target: string };
      const preview = await anonymousServer.app.inject({ method: 'GET', url: `/api/v1${grant.target}` });
      expect(preview.statusCode).toBe(206);
      expect(preview.rawPayload.length).toBe(MEDIA_PREVIEW_CHUNK_BYTES);
      expect(preview.headers['content-range']).toBe(`bytes 0-${String(MEDIA_PREVIEW_CHUNK_BYTES - 1)}/${String(bytes.length)}`);
      expect(preview.headers['cache-control']).toBe('no-store');
      expect(preview.headers['content-security-policy']).toContain('sandbox');
      const original = await anonymousServer.app.inject({ method: 'GET', url: target });
      expect(original.statusCode).toBe(200);
      expect(original.rawPayload.equals(bytes)).toBe(true);
    } finally {
      await anonymousServer.close();
      await rm(anonymousHome, { recursive: true, force: true });
    }
  });

});
