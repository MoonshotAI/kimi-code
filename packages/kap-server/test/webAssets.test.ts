import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Fastify, { type FastifyInstance } from 'fastify';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { registerWebAssetRoutes } from '../src/routes/webAssets';
import { startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

describe('web asset cache policy', () => {
  let app: FastifyInstance;
  let assetsDir: string;

  beforeEach(async () => {
    assetsDir = await mkdtemp(join(tmpdir(), 'kimi-web-assets-'));
    await mkdir(join(assetsDir, 'assets'));
    await Promise.all([
      writeFile(join(assetsDir, 'index.html'), '<main>Kimi</main>'),
      writeFile(join(assetsDir, 'assets', 'index-Dy7xs5tu.js'), 'export {};'),
      writeFile(join(assetsDir, 'assets', 'application-configuration.json'), '{}'),
      writeFile(join(assetsDir, 'favicon.svg'), '<svg></svg>'),
    ]);
    app = Fastify();
    registerWebAssetRoutes(app, assetsDir);
  });

  afterEach(async () => {
    await app.close();
    await rm(assetsDir, { recursive: true, force: true });
  });

  it('caches content-hashed assets as immutable', async () => {
    const response = await app.inject({ method: 'GET', url: '/assets/index-Dy7xs5tu.js' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it.each([
    '/index.html',
    '/sessions/active',
    '/favicon.svg',
    '/assets/application-configuration.json',
  ])(
    'does not store non-hashed asset %s',
    async (url) => {
      const response = await app.inject({ method: 'GET', url });

      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
    },
  );

  it.each([
    ['page.html', 'text/html; charset=utf-8'],
    ['chunk.mjs', 'text/javascript; charset=utf-8'],
    ['style.css', 'text/css; charset=utf-8'],
    ['manifest.json', 'application/json; charset=utf-8'],
    ['logo.svg', 'image/svg+xml'],
    ['logo.png', 'image/png'],
    ['photo.jpg', 'image/jpeg'],
    ['photo.jpeg', 'image/jpeg'],
    ['photo.webp', 'image/webp'],
    ['favicon.ico', 'image/x-icon'],
    ['font.woff2', 'font/woff2'],
    ['model.bin', 'application/octet-stream'],
  ])('serves %s with the content type the browser needs', async (name, contentType) => {
    const content = `content of ${name}`;
    await writeFile(join(assetsDir, 'assets', name), content);

    const response = await app.inject({ method: 'GET', url: `/assets/${name}` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe(contentType);
    expect(response.headers['content-length']).toBe(String(content.length));
    expect(response.body).toBe(content);
  });

  it('answers page addresses with the app and a missing file with not found', async () => {
    for (const url of [
      '/',
      '/sessions/active',
      '/sessions/active/',
      '/plugin-callback/team.sample',
      '/devices/dev_abc/plugin-callback/team.sample/oauth.cb?code=1&state=s',
    ]) {
      const page = await app.inject({ method: 'GET', url });
      expect(page.statusCode, url).toBe(200);
      expect(page.body, url).toBe('<main>Kimi</main>');
      expect(page.headers['content-type'], url).toBe('text/html; charset=utf-8');
    }
    for (const url of ['/assets/index-gone.js', '/favicon.png', '/plugin-callback/../../favicon.png']) {
      const missing = await app.inject({ method: 'GET', url });
      expect(missing.statusCode, url).toBe(404);
      expect(missing.headers['content-type'], url).toBe('text/plain; charset=utf-8');
      expect(missing.body, url).toBe('Not found');
    }
  });

  it('never serves a file outside the assets directory', async () => {
    const outside = join(assetsDir, '..', 'kimi-web-assets-outside.txt');
    await writeFile(outside, 'private');
    onTestFinished(() => rm(outside, { force: true }));

    for (const url of ['/..%2Fkimi-web-assets-outside.txt', '/assets/..%2F..%2Fkimi-web-assets-outside.txt', '/%2E%2E%2Fkimi-web-assets-outside.txt']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(404);
      expect(response.body, url).toBe('Not found');
    }
  });

  it('answers not found instead of an empty page once the app is removed from disk', async () => {
    await rm(join(assetsDir, 'index.html'));

    const response = await app.inject({ method: 'GET', url: '/' });

    expect(response.statusCode).toBe(404);
    expect(response.body).toBe('Not found');
  });
});

describe('starting the server with a web app', () => {
  it('refuses to start when the app was not built', async () => {
    const home = await mkdtemp(join(tmpdir(), 'kimi-web-assets-home-'));
    onTestFinished(() => removeDirectory(home));
    const assetsDir = join(home, 'web');
    const start = () => startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent', webAssetsDir: assetsDir });

    await expect(start()).rejects.toThrow(`Kimi web assets were not found at ${assetsDir}`);
    await mkdir(join(assetsDir, 'index.html'), { recursive: true });
    await expect(start()).rejects.toThrow(`Kimi web assets were not found at ${assetsDir}`);
  });

  it('serves pages without a token and never answers an API address with a page', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'kimi-web-assets-home-')));
    const assetsDir = join(home, 'web');
    await mkdir(assetsDir);
    await writeFile(join(assetsDir, 'index.html'), '<main>Kimi</main>');
    const server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent', webAssetsDir: assetsDir });
    onTestFinished(async () => {
      await server.close();
      await removeDirectory(home);
    });
    const get = (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${server.port}${path}`, { headers });

    const page = await get('/sessions/session_1');
    expect(page.status).toBe(200);
    expect(await page.text()).toBe('<main>Kimi</main>');

    expect((await get('/api/v1/sessions')).status).toBe(401);
    for (const path of ['/api', '/api/v1/no-such-route', '/documentation/no-such-page']) {
      const response = await get(path, { authorization: `Bearer ${server.authTokenService.getToken()}` });
      expect(response.status, path).toBe(404);
      expect(await response.text(), path).not.toContain('Kimi</main>');
    }
  });
});
