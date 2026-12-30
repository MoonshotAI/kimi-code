import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { OAuthUnauthorizedError, RetryableRefreshError } from '@moonshot-ai/kimi-code-account';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  computeUpdateStatus,
  loadPluginMarketplace,
  pluginMarketplaceCliDescription,
  withMarketplaceLatestVersions,
} from '#/utils/plugin-marketplace';

beforeEach(async () => {
  vi.stubEnv('KIMI_CODE_HOME', await mkdtemp(join(tmpdir(), 'kimi-plugin-marketplace-home-')));
});

afterEach(() => {
  vi.restoreAllMocks();
});

function catalogEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'demo',
    displayName: 'Demo',
    version: '1.0.0',
    description: 'Demo description',
    source: './demo.zip',
    sha256sum: 'a'.repeat(64),
    platforms: ['macos', 'windows', 'linux'],
    distribution: {
      category: 'third_party',
      region: 'all',
      defaultInstall: false,
      weight: 1,
    },
    ...overrides,
  };
}

async function writeCatalog(entries: readonly Record<string, unknown>[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kimi-plugin-marketplace-'));
  const file = join(dir, 'marketplace.json');
  await writeFile(file, JSON.stringify({ plugins: entries }), 'utf8');
  return file;
}

function catalogFetch(entries: readonly Record<string, unknown>[]): typeof fetch {
  return vi.fn(async () =>
    new Response(JSON.stringify({ plugins: entries }), { status: 200 }),
  ) as unknown as typeof fetch;
}

describe('pluginMarketplaceCliDescription', () => {
  it('uses the top-level description when the default locale is English', () => {
    expect(pluginMarketplaceCliDescription({
      id: 'demo',
      displayName: 'Demo',
      source: 'demo.zip',
      cliDescription: 'Default English',
      locale: {
        defaultLocale: 'en-us',
        'en-us': { cliDescription: 'Translated English' },
      },
    })).toBe('Default English');
  });

  it('uses the English translation when the default locale is not English', () => {
    expect(pluginMarketplaceCliDescription({
      id: 'demo',
      displayName: 'Demo',
      source: 'demo.zip',
      cliDescription: '默认中文',
      locale: {
        defaultLocale: 'zh-cn',
        'en-us': { cliDescription: 'English translation' },
      },
    })).toBe('English translation');
  });

  it('falls back to the legacy description when no CLI description exists', () => {
    expect(pluginMarketplaceCliDescription({
      id: 'demo',
      displayName: 'Demo',
      source: 'demo.zip',
      description: 'Legacy description',
    })).toBe('Legacy description');
    expect(pluginMarketplaceCliDescription({
      id: 'demo',
      displayName: 'Demo',
      source: 'demo.zip',
      description: '默认中文',
      locale: { defaultLocale: 'zh-cn' },
    })).toBe('默认中文');
  });

  it('prefers exact locale and base language over sibling regions', () => {
    const entry = {
      id: 'demo',
      displayName: 'Demo',
      source: 'demo.zip',
      locale: {
        defaultLocale: 'fr-fr',
        'en-us': { cliDescription: 'US English' },
        en: { cliDescription: 'Base English' },
        'zh-tw': { cliDescription: 'Taiwan Chinese' },
        zh: { cliDescription: 'Base Chinese' },
      },
    };

    expect(pluginMarketplaceCliDescription(entry, 'en')).toBe('Base English');
    expect(pluginMarketplaceCliDescription(entry, 'en-US')).toBe('US English');
    expect(pluginMarketplaceCliDescription(entry, 'zh-CN')).toBe('Base Chinese');
  });

  it('keeps the top-level description when no locale metadata exists', () => {
    expect(pluginMarketplaceCliDescription({
      id: 'demo',
      displayName: 'Demo',
      source: 'demo.zip',
      cliDescription: 'Top description',
    })).toBe('Top description');
  });
});

describe('computeUpdateStatus', () => {
  it('reports not-installed when the plugin is absent', () => {
    expect(computeUpdateStatus('1.0.0', undefined, false)).toEqual({ kind: 'not-installed' });
  });

  it('reports an update when the marketplace version is newer', () => {
    expect(computeUpdateStatus('5.1.0', '5.0.0', true)).toEqual({
      kind: 'update',
      local: '5.0.0',
      latest: '5.1.0',
    });
  });

  it('reports up-to-date when versions match', () => {
    expect(computeUpdateStatus('5.1.0', '5.1.0', true)).toEqual({
      kind: 'up-to-date',
      version: '5.1.0',
    });
  });

  it('does not offer a downgrade when the local version is ahead', () => {
    expect(computeUpdateStatus('3.1.1', '3.2.0', true)).toEqual({
      kind: 'up-to-date',
      version: '3.2.0',
    });
  });

  it('never reports an update for non-semver versions', () => {
    expect(computeUpdateStatus('latest', '5.0.0', true)).toEqual({
      kind: 'up-to-date',
      version: '5.0.0',
    });
    expect(computeUpdateStatus('5.1.0', 'dev', true)).toEqual({
      kind: 'up-to-date',
      version: 'dev',
    });
  });

  it('shows the local version even when the marketplace omits one', () => {
    expect(computeUpdateStatus(undefined, '5.0.0', true)).toEqual({
      kind: 'up-to-date',
      version: '5.0.0',
    });
  });

  it('does not claim the marketplace version as installed when the local version is unknown', () => {
    expect(computeUpdateStatus('5.1.0', undefined, true)).toEqual({
      kind: 'up-to-date',
      version: undefined,
    });
  });
});

describe('loadPluginMarketplace', () => {
  it('loads a local marketplace file and resolves relative plugin sources', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-plugin-marketplace-'));
    const file = join(dir, 'marketplace.json');
    await writeFile(
      file,
      JSON.stringify({
        plugins: [
          catalogEntry({
            id: 'kimi-datasource',
            displayName: 'Kimi Datasource',
            source: './kimi-datasource.zip',
            distribution: { category: 'official', weight: 1 },
          }),
          catalogEntry({
            id: 'superpowers',
            displayName: 'Superpowers',
            source: './curated/superpowers.zip',
            homepage: 'https://example.test/superpowers',
            keywords: ['skills', 'workflow'],
          }),
          catalogEntry({ id: 'absolute', source: join(dir, 'absolute.zip') }),
          catalogEntry({
            id: 'file-url',
            source: pathToFileURL(join(dir, 'file-url.zip')).href,
          }),
        ],
      }),
      'utf8',
    );

    const marketplace = await loadPluginMarketplace({ workDir: '/tmp/work', source: file });

    expect(marketplace.source).toBe(file);
    expect(marketplace.plugins.map((entry) => [entry.id, entry.source])).toEqual([
      ['kimi-datasource', join(file, '..', 'kimi-datasource.zip')],
      ['superpowers', join(file, '..', 'curated/superpowers.zip')],
      ['absolute', join(file, '..', 'absolute.zip')],
      ['file-url', join(file, '..', 'file-url.zip')],
    ]);
    expect(marketplace.plugins[0]).toMatchObject({ classification: 'official', tier: 'official' });
    expect(marketplace.plugins[1]).toMatchObject({
      classification: 'third_party',
      tier: 'curated',
      homepage: 'https://example.test/superpowers',
      keywords: ['skills', 'workflow'],
    });
  });

  it('loads the default marketplace with injectable fetch and managed OAuth', async () => {
    vi.stubEnv('KIMI_CODE_BASE_URL', 'https://api.example.test/coding/v1/');
    const fetchImpl = catalogFetch([catalogEntry()]);

    await loadPluginMarketplace({
      workDir: '/tmp/work',
      fetchImpl,
      getAccessToken: async () => 'managed-token',
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.example.test/coding/v1/plugins/marketplace',
      expect.objectContaining({ headers: expect.any(Headers) }),
    );
    const init = vi.mocked(fetchImpl).mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer managed-token');
    expect(new Headers(init?.headers).get('Accept')).toBe('application/json');
  });

  it('does not use the source checkout fallback for explicit marketplace sources', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch failed');
    }) as unknown as typeof fetch;

    await expect(
      loadPluginMarketplace({
        workDir: '/tmp/work',
        source: 'https://example.test/marketplace.json',
        fetchImpl,
      }),
    ).rejects.toThrow('fetch failed');
  });

  it('rejects an entry without a source', async () => {
    const file = await writeCatalog([catalogEntry({ source: '   ' })]);

    await expect(loadPluginMarketplace({ workDir: '/tmp/work', source: file })).rejects.toThrow(
      /must define "source"/,
    );
  });

  it('loads an explicit remote marketplace with injectable fetch', async () => {
    const source = 'https://example.test/coding/v1/plugins/marketplace';
    const fetchImpl = catalogFetch([catalogEntry({ source: 'artifact.zip' })]);

    const marketplace = await loadPluginMarketplace({ workDir: '/tmp/work', source, fetchImpl });

    expect(fetchImpl).toHaveBeenCalledWith(source, undefined);
    expect(marketplace.plugins[0]?.source).toBe(new URL('artifact.zip', source).toString());
  });

  it('rejects malformed marketplace entries', async () => {
    const file = await writeCatalog([catalogEntry({ id: undefined })]);

    await expect(loadPluginMarketplace({ workDir: '/tmp/work', source: file })).rejects.toThrow(
      /must define "id"/,
    );
  });

  it('rejects unknown marketplace distribution categories', async () => {
    const file = await writeCatalog([catalogEntry({ distribution: { category: 'community' } })]);

    await expect(loadPluginMarketplace({ workDir: '/tmp/work', source: file })).rejects.toThrow(
      /"distribution.category" must be one of/,
    );
  });

  it('rejects unknown marketplace entry types and accepts legacy type aliases', async () => {
    const invalid = await writeCatalog([catalogEntry({ type: 'integration' })]);
    await expect(loadPluginMarketplace({ workDir: '/tmp/work', source: invalid })).rejects.toThrow(
      /"type" must be "plugin"/,
    );
    for (const type of ['managed', 'guide', 'plugin']) {
      const file = await writeCatalog([catalogEntry({ type })]);
      await expect(loadPluginMarketplace({ workDir: '/tmp/work', source: file })).resolves.toMatchObject({
        plugins: [expect.objectContaining({ id: 'demo' })],
      });
    }
  });

  it('parses all codegw metadata without changing ordering or billing data', async () => {
    const file = await writeCatalog([
      catalogEntry({
        id: 'cloudbase',
        displayName: 'CloudBase',
        homepage: 'https://example.test/cloudbase',
        keywords: ['cloud', 'database'],
        iconUrl: 'https://example.test/icon.png',
        filename: 'cloudbase-1.0.0.zip',
        cliDescription: 'CLI description',
        locale: {
          defaultLocale: 'en-us',
          'zh-cn': {
            cliDescription: '命令行介绍',
            longDescription: '完整介绍',
            shortDescription: '短介绍',
          },
        },
        platforms: ['macos', 'cloud'],
        distribution: {
          category: 'official',
          region: 'all',
          defaultInstall: false,
          weight: 10,
          userLevel: { tier: 2 },
        },
        billing: { type: 'free' },
      }),
      catalogEntry({ id: 'second', distribution: { category: 'third_party', weight: 1 } }),
    ]);

    const marketplace = await loadPluginMarketplace({ workDir: '/tmp/work', source: file });

    expect(marketplace.plugins.map((entry) => entry.id)).toEqual(['cloudbase', 'second']);
    expect(marketplace.plugins[0]).toEqual({
      id: 'cloudbase',
      displayName: 'CloudBase',
      source: join(file, '..', 'demo.zip'),
      classification: 'official',
      tier: 'official',
      version: '1.0.0',
      description: 'Demo description',
      homepage: 'https://example.test/cloudbase',
      keywords: ['cloud', 'database'],
      iconUrl: 'https://example.test/icon.png',
      sha256sum: 'a'.repeat(64),
      filename: 'cloudbase-1.0.0.zip',
      cliDescription: 'CLI description',
      locale: {
        defaultLocale: 'en-us',
        'zh-cn': {
          cliDescription: '命令行介绍',
          longDescription: '完整介绍',
          shortDescription: '短介绍',
        },
      },
      platforms: ['darwin', 'cloud'],
      distribution: {
        category: 'official',
        region: 'all',
        defaultInstall: false,
        weight: 10,
        userLevel: { tier: 2 },
      },
      billing: { type: 'free' },
    });
  });

  it('accepts Node runtime platform names in custom catalogs', async () => {
    const file = await writeCatalog([catalogEntry({ platforms: ['darwin', 'win32', 'linux'] })]);

    const marketplace = await loadPluginMarketplace({ workDir: '/tmp/work', source: file });

    expect(marketplace.plugins[0]?.platforms).toEqual(['darwin', 'win32', 'linux']);
  });

  it('accepts file URLs and preserves catalog order and weights', async () => {
    const file = await writeCatalog([
      catalogEntry({ id: 'first', distribution: { category: 'third_party', weight: 1 } }),
      catalogEntry({ id: 'second', distribution: { category: 'official', weight: 100 } }),
    ]);

    const marketplace = await loadPluginMarketplace({
      workDir: '/tmp/work',
      source: pathToFileURL(file).href,
    });

    expect(marketplace.plugins.map((entry) => [entry.id, entry.distribution?.weight])).toEqual([
      ['first', 1],
      ['second', 100],
    ]);
    expect(marketplace.plugins.map((entry) => entry.classification)).toEqual([
      'third_party',
      'official',
    ]);
  });

  it('allows anonymous default marketplace browsing without credentials', async () => {
    const emptyHome = await mkdtemp(join(tmpdir(), 'kimi-empty-home-'));
    vi.stubEnv('KIMI_CODE_HOME', emptyHome);
    vi.stubEnv('KIMI_CODE_BASE_URL', 'https://api.example.test/coding/v1');
    const fetchImpl = catalogFetch([catalogEntry()]);

    const marketplace = await loadPluginMarketplace({ workDir: '/tmp/work', fetchImpl });

    expect(marketplace.plugins).toHaveLength(1);
    const init = vi.mocked(fetchImpl).mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('Authorization')).toBeNull();
    expect(new Headers(init?.headers).get('Accept')).toBe('application/json');
  });

  it('does not fall back to the source checkout when the default catalog fails', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch failed');
    }) as unknown as typeof fetch;

    await expect(
      loadPluginMarketplace({
        workDir: '/tmp/work',
        fetchImpl,
        getAccessToken: async () => 'managed-token',
      }),
    ).rejects.toThrow('fetch failed');
  });

  it('reads legacy field aliases and derives versions from GitHub sources', async () => {
    const file = await writeCatalog([
      {
        id: 'legacy',
        name: 'Legacy',
        url: './legacy.zip',
        tier: 'official',
        version: '1.0.0',
      },
      {
        id: 'github',
        downloadUrl: 'https://github.com/example/repo/releases/tag/v2.3.4',
      },
    ]);

    const marketplace = await loadPluginMarketplace({ workDir: '/tmp/work', source: file });
    expect(marketplace.plugins[0]).toMatchObject({
      id: 'legacy',
      displayName: 'Legacy',
      source: join(file, '..', 'legacy.zip'),
      classification: 'official',
      tier: 'official',
      version: '1.0.0',
    });
    expect(marketplace.plugins[1]).toMatchObject({ id: 'github', version: '2.3.4' });
  });

  it('resolves latest versions for bare GitHub sources without replacing declared versions', async () => {
    const file = await writeCatalog([
      { id: 'github', source: 'https://github.com/example/repo' },
      catalogEntry(),
    ]);
    const marketplace = await loadPluginMarketplace({ workDir: '/tmp/work', source: file });
    const fetchImpl = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://github.com/example/repo/releases/tag/v2.3.4' },
      }),
    ) as unknown as typeof fetch;

    const enriched = await withMarketplaceLatestVersions(marketplace, fetchImpl);

    expect(enriched.plugins.map((entry) => [entry.id, entry.version])).toEqual([
      ['github', '2.3.4'],
      ['demo', '1.0.0'],
    ]);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://github.com/example/repo/releases/latest',
      expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) }),
    );
  });

  it('accepts minimal custom marketplace entries', async () => {
    const file = await writeCatalog([{ id: 'minimal', source: './plugin' }]);

    const marketplace = await loadPluginMarketplace({ workDir: '/tmp/work', source: file });

    expect(marketplace.plugins).toEqual([
      expect.objectContaining({
        id: 'minimal',
        displayName: 'minimal',
        source: join(file, '..', 'plugin'),
        version: undefined,
        sha256sum: undefined,
        platforms: undefined,
        distribution: undefined,
      }),
    ]);
  });

  it('rejects an invalid SHA-256 digest', async () => {
    const file = await writeCatalog([catalogEntry({ sha256sum: 'invalid' })]);

    await expect(loadPluginMarketplace({ workDir: '/tmp/work', source: file })).rejects.toThrow(
      /SHA-256 hex digest/,
    );
  });

  it('rejects unsupported marketplace platforms', async () => {
    const file = await writeCatalog([catalogEntry({ platforms: ['freebsd'] })]);

    await expect(loadPluginMarketplace({ workDir: '/tmp/work', source: file })).rejects.toThrow(
      /"platforms" must contain only/,
    );
  });

  it('rejects malformed locale blocks', async () => {
    const file = await writeCatalog([catalogEntry({ locale: { 'zh-cn': 'invalid' } })]);

    await expect(loadPluginMarketplace({ workDir: '/tmp/work', source: file })).rejects.toThrow(
      /locale "zh-cn" must be an object/,
    );
  });

  it('does not retry catalog HTTP 401 or 403 anonymously', async () => {
    for (const status of [401, 403]) {
      const fetchImpl = vi.fn(async () => new Response(null, { status })) as unknown as typeof fetch;
      await expect(
        loadPluginMarketplace({
          workDir: '/tmp/work',
          fetchImpl,
          getAccessToken: async () => 'managed-token',
        }),
      ).rejects.toThrow(`Plugin marketplace returned HTTP ${status}`);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it('browses the default marketplace anonymously when the stored login was rejected', async () => {
    const fetchImpl = catalogFetch([catalogEntry()]);

    const marketplace = await loadPluginMarketplace({
      workDir: '/tmp/work',
      fetchImpl,
      getAccessToken: async () => {
        throw new OAuthUnauthorizedError(
          'Stored token for "kimi-code" was rejected; re-login required.',
          { reason: 'revoked' },
        );
      },
    });

    expect(marketplace.plugins).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = vi.mocked(fetchImpl).mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('Authorization')).toBeNull();
  });

  it('does not hide a failed token refresh as anonymous access', async () => {
    const fetchImpl = catalogFetch([catalogEntry()]);
    const failure = new RetryableRefreshError('Token refresh failed (HTTP 502).');

    await expect(
      loadPluginMarketplace({
        workDir: '/tmp/work',
        fetchImpl,
        getAccessToken: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('preserves catalog entries while reconciling only changed availability', async () => {
    const entries = [
      catalogEntry({ id: 'desktop-only', clients: ['desktop'] }),
      catalogEntry({ id: 'cli-only', clients: ['cli'] }),
      catalogEntry({ id: 'legacy' }),
      catalogEntry({ id: 'unknown-client', clients: ['web'] }),
    ];
    const expectedIds = entries.map((entry) => entry['id']);
    const fetchImpl = catalogFetch(entries);
    const changes: boolean[] = [];
    const load = () => loadPluginMarketplace({
      workDir: '/tmp/work',
      source: 'https://marketplace.test/plugins/marketplace',
      fetchImpl,
      reconcileAvailability: async (changed) => {
        changes.push(changed);
      },
    });

    expect((await load()).plugins.map((entry) => entry.id)).toEqual(expectedIds);
    expect((await load()).plugins.map((entry) => entry.id)).toEqual(expectedIds);
    entries[0]!['clients'] = ['desktop', 'cli'];
    expect((await load()).plugins.map((entry) => entry.id)).toEqual(expectedIds);
    entries[0]!['clients'] = ['desktop'];
    expect((await load()).plugins.map((entry) => entry.id)).toEqual(expectedIds);
    expect(changes).toEqual([true, false, true, true]);
  });
});
