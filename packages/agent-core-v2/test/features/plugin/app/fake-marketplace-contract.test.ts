import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { zipArchive } from '@moonshot-ai/testkit/fixtures';
import { createKimiServices, serviceError, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { downloadZip } from '#/features/plugin/app/archive';
import { PluginManager } from '#/features/plugin/app/manager';
import { parsePluginMarketplace, pluginMarketplaceUrl, readPluginMarketplace } from '#/features/plugin/app/marketplace';

let services: KimiServices;
let home: string;

beforeEach(async () => {
  services = createKimiServices();
  home = await mkdtemp(join(tmpdir(), 'fake-marketplace-contract-'));
});

afterEach(async () => {
  await services.close();
  await rm(home, { recursive: true, force: true });
});

function demoArchive(): Uint8Array {
  return zipArchive({
    'kimi.plugin.json': JSON.stringify({ name: 'demo', version: '1.0.0', skills: ['./skills'] }),
    'skills/demo/SKILL.md': '---\nname: demo\ndescription: Demo skill\n---\n\nBody',
  });
}

describe('the testkit Kimi services answer the real plugin marketplace client', () => {
  it('serves a catalog the client parses and an archive the plugin manager verifies and installs', async () => {
    const archive = services.pluginArchive('demo-1.0.0.zip', demoArchive());
    services.pluginMarketplace({
      plugins: [{ id: 'demo', displayName: 'Demo', version: '1.0.0', source: archive.url, sha256sum: archive.sha256 }],
    });

    const read = await readPluginMarketplace({ source: pluginMarketplaceUrl(services.baseUrl), workDir: home, fetchImpl: services.fetch });
    const entry = parsePluginMarketplace(read.raw, read.location).plugins[0];
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();
    const installed = await manager.install(entry?.source ?? '', {
      expectedSha256: entry?.sha256sum,
      expectedPluginId: 'demo',
      origin: 'marketplace',
      catalogId: 'demo',
      fetchImpl: services.fetch,
    });

    expect(entry).toMatchObject({ id: 'demo', version: '1.0.0', source: archive.url, sha256sum: archive.sha256 });
    expect(installed).toMatchObject({ id: 'demo', origin: 'marketplace', catalogId: 'demo', skillCount: 1 });
    expect(await readFile(join(installed.root, 'skills', 'demo', 'SKILL.md'), 'utf8')).toContain('name: demo');
    expect(services.requests().map((request) => request.endpoint)).toEqual(['plugin-marketplace', 'plugin-archive']);
    expect(() => services.verify()).not.toThrow();
  });

  it('reports a catalog failure as the HTTP status the client sees', async () => {
    services.pluginMarketplace(serviceError(503, 'catalog unavailable'));

    await expect(
      readPluginMarketplace({ source: pluginMarketplaceUrl(services.baseUrl), workDir: home, fetchImpl: services.fetch }),
    ).rejects.toThrow('Plugin marketplace returned HTTP 503');
  });

  it('refuses an archive that requires a token until the client sends one', async () => {
    const archive = services.pluginArchive('private.zip', demoArchive(), { requireToken: true });
    const signedFetch: typeof fetch = (input, init) => services.fetch(input, { ...init, headers: { authorization: 'Bearer managed-token' } });

    await expect(downloadZip(archive.url, undefined, services.fetch)).rejects.toThrow('Failed to download zip: HTTP 401');
    const bytes = await downloadZip(archive.url, undefined, signedFetch);

    expect(bytes.length).toBe(archive.size);
    expect(() => services.verify()).not.toThrow();
  });
});
