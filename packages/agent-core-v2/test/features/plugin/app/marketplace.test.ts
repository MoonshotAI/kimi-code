import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  OAuthUnauthorizedError,
  RetryableRefreshError,
} from '@moonshot-ai/kimi-code-account';

import {
  isMarketplaceNetworkError,
  isMissingMarketplaceTokenError,
  marketplaceEntryInstallableOnHost,
  marketplaceEntryVisibleOnHost,
  MarketplaceHttpError,
  parsePluginMarketplace,
  pluginClientForIdentity,
  readPluginMarketplace,
  resolveMarketplaceLocation,
  withLatestVersions,
} from '#/features/plugin/app/marketplace';

const location = resolveMarketplaceLocation('https://plugins.example.test/catalog.json', '/work');

function parseEntries(...plugins: readonly unknown[]) {
  return parsePluginMarketplace(JSON.stringify({ plugins }), location).plugins;
}

describe('a Windows home path in a plugin catalog', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('points to the home directory, for the catalog itself and for its plugins', () => {
    const home = 'C:\\Users\\me';
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);

    expect(resolveMarketplaceLocation('~\\catalog.json', '/work')).toMatchObject({ resolved: join(home, 'catalog.json') });
    expect(parseEntries({ id: 'board', source: '~\\plugins\\board.zip' })).toMatchObject([
      { source: join(home, 'plugins\\board.zip') },
    ]);
  });
});

describe('a plugin catalog maintained by hand', () => {
  it.each([
    { label: 'is not JSON', raw: '{"plugins": [', message: /^Plugin marketplace is not valid JSON: .*JSON/ },
    { label: 'is a list', raw: '[]', message: 'Plugin marketplace must be an object.' },
    { label: 'has no plugin list', raw: '{"plugins":{}}', message: 'Plugin marketplace must contain a "plugins" array.' },
  ])('is refused with the reason when it $label', ({ raw, message }) => {
    expect(() => parsePluginMarketplace(raw, location)).toThrow(message);
  });

  it.each([
    { entry: 'board', message: 'Plugin marketplace entry 2 must be an object.' },
    { entry: { source: './board.zip' }, message: 'Plugin marketplace entry 2 must define "id".' },
    { entry: { type: 1 }, message: 'Plugin marketplace entry board "type" must be a string.' },
    { entry: { tier: 1 }, message: 'Plugin marketplace entry board "tier" must be a string.' },
    { entry: { tier: 'gold' }, message: /^Plugin marketplace entry board "tier" must be one of: .*official.*curated/ },
    { entry: { distribution: 'official' }, message: 'Plugin marketplace entry board must define "distribution".' },
    {
      entry: { distribution: { category: 'official', defaultInstall: 'yes' } },
      message: 'Plugin marketplace entry board "distribution.defaultInstall" must be a boolean.',
    },
    {
      entry: { distribution: { category: 'official', weight: '10' } },
      message: 'Plugin marketplace entry board "distribution.weight" must be a number.',
    },
    { entry: { platforms: [] }, message: 'Plugin marketplace entry board "platforms" must be a non-empty array.' },
    { entry: { locale: 'en' }, message: 'Plugin marketplace entry board "locale" must be an object.' },
  ])('names the entry and field to fix: $message', ({ entry, message }) => {
    const second = typeof entry === 'string' || 'source' in entry ? entry : { id: 'board', source: './board.zip', ...entry };
    expect(() => parseEntries({ id: 'chart', source: './chart.zip' }, second)).toThrow(message);
  });

  it('shows the version written in the source address of each plugin', () => {
    const versions = parseEntries(
      { id: 'fragment', source: 'https://git.example.test/acme/plugins.git#v1.2.0:packages/board' },
      { id: 'plain-fragment', source: 'https://git.example.test/acme/board.git#2.0.0-beta.1' },
      { id: 'encoded', source: 'https://git.example.test/acme/board.git#v3.0.0%2Bbuild' },
      { id: 'gitlab', source: 'https://git.example.test/acme/tools/board/-/tree/v4.1.0' },
      { id: 'branch-fragment', source: 'https://git.example.test/acme/board.git#main' },
      { id: 'branch-gitlab', source: 'https://git.example.test/acme/board/-/tree/main' },
      { id: 'broken-encoding', source: 'https://git.example.test/acme/board.git#v1%' },
      { id: 'declared', version: '9.0.0', source: 'https://git.example.test/acme/board.git#v1.2.0' },
    ).map(({ id, version }) => [id, version]);

    expect(Object.fromEntries(versions)).toEqual({
      fragment: '1.2.0',
      'plain-fragment': '2.0.0-beta.1',
      encoded: '3.0.0+build',
      gitlab: '4.1.0',
      'branch-fragment': undefined,
      'branch-gitlab': undefined,
      'broken-encoding': undefined,
      declared: '9.0.0',
    });
  });

  it('still lists every plugin when the latest version of one cannot be looked up', async () => {
    const marketplace = {
      source: location.resolved,
      plugins: parseEntries(
        { id: 'limited', source: 'https://github.com/acme/limited' },
        { id: 'offline', source: 'https://github.com/acme/offline' },
        { id: 'released', source: 'https://github.com/acme/released' },
        { id: 'local', source: '/plugins/local' },
      ),
    };
    const requested: string[] = [];
    const result = await withLatestVersions(marketplace, async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      requested.push(url);
      if (url.includes('/offline/')) throw new TypeError('fetch failed');
      if (url.includes('/limited/')) return new Response(null, { status: 429 });
      return new Response(null, {
        status: 302,
        headers: { location: 'https://github.com/acme/released/releases/tag/v1.4.0' },
      });
    });

    expect(result.plugins.map(({ id, version }) => [id, version])).toEqual([
      ['limited', undefined],
      ['offline', undefined],
      ['released', '1.4.0'],
      ['local', undefined],
    ]);
    expect(requested.toSorted()).toEqual([
      'https://github.com/acme/limited/releases/latest',
      'https://github.com/acme/offline/releases/latest',
      'https://github.com/acme/released/releases/latest',
    ]);
  });

  it('refuses an empty catalog address', () => {
    expect(() => resolveMarketplaceLocation('  ', '/work')).toThrow('cannot be empty');
  });
});

describe('isMarketplaceNetworkError', () => {
  it('classifies timeouts, transport failures, throttling, and 5xx responses as network errors', async () => {
    const httpError = await readPluginMarketplace({
      source: location.resolved,
      workDir: '/work',
      fetchImpl: async () => new Response(null, { status: 503 }),
    }).catch((error: unknown) => error);

    expect(httpError).toBeInstanceOf(MarketplaceHttpError);
    expect((httpError as Error).message).toBe('Plugin marketplace returned HTTP 503');
    expect(isMarketplaceNetworkError(httpError)).toBe(true);
    expect(isMarketplaceNetworkError(new MarketplaceHttpError(429))).toBe(true);
    expect(isMarketplaceNetworkError(new DOMException('timed out', 'TimeoutError'))).toBe(true);
    expect(
      isMarketplaceNetworkError(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })),
    ).toBe(true);
    expect(isMarketplaceNetworkError(new RetryableRefreshError('Token refresh failed (HTTP 502).'))).toBe(true);
  });

  it('classifies 4xx responses, rejected credentials, and invalid catalogs as non-network errors', () => {
    expect(isMarketplaceNetworkError(new MarketplaceHttpError(401))).toBe(false);
    expect(isMarketplaceNetworkError(new MarketplaceHttpError(404))).toBe(false);
    expect(
      isMarketplaceNetworkError(
        new OAuthUnauthorizedError('Stored token for "kimi-code" was rejected; re-login required.'),
      ),
    ).toBe(false);
    expect(isMarketplaceNetworkError(new Error('Plugin marketplace is not valid JSON'))).toBe(false);
  });
});

describe('isMissingMarketplaceTokenError', () => {
  it('treats a signed-out or rejected login as having no token, whatever the wording', () => {
    expect(
      isMissingMarketplaceTokenError(
        new OAuthUnauthorizedError('No token for "kimi-code". Run /login to authenticate.', {
          reason: 'missing',
        }),
      ),
    ).toBe(true);
    expect(
      isMissingMarketplaceTokenError(
        new OAuthUnauthorizedError('Stored token for "kimi-code" was rejected; re-login required.', {
          reason: 'revoked',
        }),
      ),
    ).toBe(true);
    expect(isMissingMarketplaceTokenError(new OAuthUnauthorizedError('any wording'))).toBe(true);
  });

  it('does not treat a failed refresh or an unrelated error as having no token', () => {
    expect(isMissingMarketplaceTokenError(new RetryableRefreshError('Token refresh failed (HTTP 502).'))).toBe(false);
    expect(isMissingMarketplaceTokenError(new Error('No token for "kimi-code". Run /login to authenticate.'))).toBe(false);
  });
});

describe('surface-aware marketplace client filtering', () => {
  it('exposes desktop and web plugins on web surface while keeping tui filtered as cli', () => {
    const webClient = pluginClientForIdentity('kimi_code_cli', 'web');
    const tuiClient = pluginClientForIdentity('kimi_code_cli', 'tui');
    const desktopClient = pluginClientForIdentity('kimi_code_desktop', 'desktop');
    const [desktopOnly, webOnly, cliOnly] = parseEntries(
      { id: 'ui-desktop', source: './ui-desktop.zip', clients: ['desktop'] },
      { id: 'ui-web', source: './ui-web.zip', clients: ['web'] },
      { id: 'cli-tool', source: './cli-tool.zip', clients: ['cli'] },
    );

    expect([webClient, tuiClient, desktopClient]).toEqual(['web', 'cli', 'desktop']);
    expect(marketplaceEntryVisibleOnHost(desktopOnly!, webClient, 'darwin')).toBe(true);
    expect(marketplaceEntryInstallableOnHost(desktopOnly!, webClient, 'darwin')).toBe(true);
    expect(marketplaceEntryVisibleOnHost(webOnly!, webClient, 'darwin')).toBe(true);
    expect(marketplaceEntryVisibleOnHost(cliOnly!, webClient, 'darwin')).toBe(false);
    expect(marketplaceEntryVisibleOnHost(desktopOnly!, tuiClient, 'darwin')).toBe(false);
    expect(marketplaceEntryInstallableOnHost(desktopOnly!, tuiClient, 'darwin')).toBe(false);
    expect(marketplaceEntryVisibleOnHost(cliOnly!, tuiClient, 'darwin')).toBe(true);
    expect(marketplaceEntryVisibleOnHost(webOnly!, desktopClient, 'darwin')).toBe(false);
  });
});
