import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { parsePluginMarketplace, resolveInstallSource } from '@moonshot-ai/agent-core-v2';

import { buildPluginMarketplaceCdn } from '../../scripts/build-plugin-marketplace-cdn.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const PLUGINS_ROOT = join(REPO_ROOT, 'plugins');
const CATALOG_URL = 'https://cdn.example.test/plugins/marketplace.json';
const PINNED_IDS = ['superpowers', 'vercel-plugin', 'modern-web-guidance'];

describe('plugin marketplace CDN catalog', () => {
  it('produces entries the managed marketplace assertion accepts', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'kimi-plugin-cdn-managed-'));
    try {
      await buildPluginMarketplaceCdn({ pluginsRoot: PLUGINS_ROOT, outDir });
      const raw = await readFile(join(outDir, 'marketplace.json'), 'utf8');
      const marketplace = parsePluginMarketplace(raw, {
        raw: CATALOG_URL,
        kind: 'remote',
        resolved: CATALOG_URL,
      });

      expect(marketplace.plugins.length).toBeGreaterThan(0);
      for (const entry of marketplace.plugins) {
        expect(entry.version).toBeDefined();
        expect(entry.distribution).toBeDefined();
        expect(entry.platforms).toBeDefined();
        expect(resolveInstallSource(entry.source).kind).toBe('zip-url');
        expect(entry.sha256sum).toMatch(/^[a-f0-9]{64}$/);
      }
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('stamps the digest of the archive it produced', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'kimi-plugin-cdn-digest-'));
    try {
      await buildPluginMarketplaceCdn({ pluginsRoot: PLUGINS_ROOT, outDir });
      const parsed = JSON.parse(await readFile(join(outDir, 'marketplace.json'), 'utf8')) as {
        plugins: Array<{ id: string; source: string; sha256sum?: string }>;
      };

      const packaged = parsed.plugins.filter((entry) => entry.source.startsWith('./'));
      expect(packaged.map((entry) => entry.id)).toEqual(
        expect.arrayContaining(['kimi-datasource', 'kimi-browser-extension']),
      );
      for (const entry of packaged) {
        const archive = join(outDir, entry.source.replace(/^\.\//, ''));
        const digest = createHash('sha256')
          .update(await readFile(archive))
          .digest('hex');
        expect(entry.sha256sum).toBe(digest);
      }
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('pins every curated GitHub entry to a tagged archive with a digest', async () => {
    const parsed = JSON.parse(await readFile(join(PLUGINS_ROOT, 'marketplace.json'), 'utf8')) as {
      plugins: Array<{ id: string; source: string; version?: string; sha256sum?: string }>;
    };

    for (const id of PINNED_IDS) {
      const entry = parsed.plugins.find((candidate) => candidate.id === id);
      expect(entry).toBeDefined();
      expect(entry?.source).toMatch(
        /^https:\/\/github\.com\/[^/]+\/[^/]+\/archive\/refs\/tags\/[^/]+\.zip$/,
      );
      expect(entry?.sha256sum).toMatch(/^[a-f0-9]{64}$/);
      expect(entry?.version).toBeDefined();
      expect(resolveInstallSource(entry?.source ?? '').kind).toBe('zip-url');
    }

    for (const entry of parsed.plugins) {
      if (!/^https?:\/\//.test(entry.source)) continue;
      expect(resolveInstallSource(entry.source).kind).not.toBe('github');
    }
  });
});
