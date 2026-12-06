import { afterEach, beforeEach, describe, expect, it, mock, spyOn, type Mock } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { KIMI_CODE_PROVIDER_NAME, KimiOAuthToolkit } from "@moonshot-ai/kimi-code-oauth";
import { ScopeActivation, _clearScopedRegistryForTests, registerScopedService } from "#/_base/di/scope";
import { createScopedTestHost, SILENT_TEST_LOGGER, stubPair, type ScopedTestHost } from "#/_base/di/test";
import { ILogService } from "#/_base/log/log";
import { IBootstrapService } from "#/app/bootstrap/bootstrap";
import { IManagedPolicyService } from "#/app/managedPolicy/managedPolicy";
import type { FetchLike } from "#/_base/utils/fetchLike";
import { pluginAvailabilitySourceKey } from "#/app/plugin/availability";
import { PluginMarketplaceService, type MarketplacePluginInstall } from "#/app/plugin/marketplaceService";
import { IPluginService } from "#/app/plugin/plugin";
import { installResolvedMarketplacePlugin, PluginService } from "#/app/plugin/pluginService";
import * as pluginStore from "#/app/plugin/store";
import type { InstalledFile, InstalledRecord } from "#/app/plugin/store";
import type { PluginMutationSummary, ReloadSummary } from "#/app/plugin/types";
import { IRegionService } from "#/app/region/region";
import { LifecycleScope } from "#/app/scopes";
import { ITelemetryService, noopTelemetryService, type TelemetryAppenderRecord } from "#/app/telemetry/telemetry";
import { TelemetryService } from "#/app/telemetry/telemetryService";
import { ISkillDiscovery } from "#/features/skill/catalog/skillDiscovery";
import { IProviderService, type ProviderConfig } from "#/llm-adapter/provider/provider";
import { setGlobal, restoreGlobals } from "#test/helpers/stubs";
import { stubBootstrap } from "../bootstrap/stubs";
import { stubManagedPolicyService } from "../managedPolicy/stubs";
import { stubProviderService } from "../provider/stubs";
import { createZipFromDir } from "./zip-helper";

let readInstalled: Mock<typeof pluginStore.readInstalled>;
let writeInstalled: Mock<typeof pluginStore.writeInstalled>;

function makeHost(
  homeDir: string,
  providers = stubProviderService(),
  env: NodeJS.ProcessEnv = {},
  telemetry: ITelemetryService = noopTelemetryService,
  log: ILogService = SILENT_TEST_LOGGER,
): ScopedTestHost {
  return createScopedTestHost([
    stubPair(IBootstrapService, stubBootstrap(homeDir, env)),
    stubPair(IManagedPolicyService, stubManagedPolicyService()),
    stubPair(IProviderService, providers),
    stubPair(IRegionService, {
      _serviceBrand: undefined,
      current: () => ({ region: 'mainland-cn', source: 'default' }),
      getRegionAsync: async () => 'mainland-cn',
    } satisfies IRegionService),
    stubPair(ILogService, log),
    stubPair(ISkillDiscovery, {
      _serviceBrand: undefined,
      discover: async () => ({
        skills: [],
        variants: [],
        skipped: [],
        scannedRoots: [],
        scannedDirectories: [],
      }),
    } satisfies ISkillDiscovery),
    stubPair(ITelemetryService, telemetry),
  ]);
}

async function writeInstalledFile(homeDir: string, contents: string): Promise<void> {
  await mkdir(path.join(homeDir, 'plugins'), { recursive: true });
  await writeFile(path.join(homeDir, 'plugins', 'installed.json'), contents, 'utf8');
}

async function writeValidInstalledFile(homeDir: string): Promise<void> {
  await writeInstalledFile(homeDir, JSON.stringify({ version: 1, plugins: [] }));
}

async function writeMarketplaceCatalog(
  homeDir: string,
  plugins: readonly Record<string, unknown>[],
): Promise<string> {
  const file = path.join(homeDir, 'marketplace.json');
  await writeFile(file, JSON.stringify({ plugins }), 'utf8');
  return file;
}

function installedFile(id: string, root: string, enabled = true): InstalledFile {
  return {
    version: 1,
    plugins: [
      {
        id,
        root,
        source: 'local-path',
        enabled,
        installedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        originalSource: root,
      },
    ],
  };
}

function githubInstalledFile(id: string, root: string): InstalledFile {
  const local = installedFile(id, root).plugins[0]!;
  return {
    version: 1,
    plugins: [
      {
        ...local,
        source: 'github',
        originalSource: `https://github.com/example/${id}`,
        github: {
          owner: 'example',
          repo: id,
          ref: { kind: 'tag', value: 'v1.0.0' },
        },
      },
    ],
  };
}

async function persistedPluginIds(homeDir: string): Promise<readonly string[]> {
  const contents = await readFile(path.join(homeDir, 'plugins', 'installed.json'), 'utf8');
  return (JSON.parse(contents) as InstalledFile).plugins.map((plugin) => plugin.id);
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function makePluginDir(name: string, manifest: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), `plugin-${name}-`));
  await writeFile(
    path.join(root, 'kimi.plugin.json'),
    JSON.stringify({ name, ...manifest }),
    'utf8',
  );
  return realpath(root);
}

describe('PluginService (plugin boundary)', () => {
  const createdDirs: string[] = [];

  async function makeHome(): Promise<string> {
    const home = await mkdtemp(path.join(tmpdir(), 'kimi-home-'));
    createdDirs.push(home);
    return home;
  }

  beforeEach(() => {
    _clearScopedRegistryForTests();
    registerScopedService(
      LifecycleScope.App,
      IPluginService,
      PluginService,
      ScopeActivation.OnDemand,
      'plugin',
    );
    readInstalled = spyOn(pluginStore, 'readInstalled');
    writeInstalled = spyOn(pluginStore, 'writeInstalled');
  });

  afterEach(async () => {
    restoreGlobals();
    mock.restore();
    while (createdDirs.length > 0) {
      const dir = createdDirs.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  it('reads an installed record written before origins existed as an unknown origin', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('legacy-origin', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('legacy-origin', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'legacy-origin', origin: 'unknown', catalogId: undefined }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('keeps a marketplace origin and its catalog id across a reload', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('catalog-origin', {});
    createdDirs.push(pluginRoot);
    const file = installedFile('catalog-origin', pluginRoot);
    await writeInstalledFile(
      home,
      JSON.stringify({
        version: 1,
        plugins: [{ ...file.plugins[0], origin: 'marketplace', catalogId: 'catalog-entry' }],
      }),
    );
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({
          id: 'catalog-origin',
          origin: 'marketplace',
          catalogId: 'catalog-entry',
        }),
      ]);
      await svc.reloadPlugins();
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ origin: 'marketplace', catalogId: 'catalog-entry' }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('installs a pre-resolved marketplace artifact without resolving the catalog again', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const sourceRoot = await makePluginDir('resolved-demo', { version: '2.0.0' });
    createdDirs.push(sourceRoot);
    const buffer = await createZipFromDir(sourceRoot);
    const artifactFetch = mock(async () => new Response(buffer)) as unknown as typeof fetch;
    const catalogFetch = mock(async () => {
      throw new Error('catalog should not be fetched');
    });
    setGlobal('fetch', catalogFetch);
    const marketplaceSource = 'https://marketplace.example.test/catalog?token=secret';
    const resolved: MarketplacePluginInstall = {
      source: 'https://marketplace.example.test/resolved-demo.zip',
      version: '2.0.0',
      sha256sum: createHash('sha256').update(buffer).digest('hex'),
      catalogId: 'resolved-demo',
      marketplaceSource,
      origin: 'marketplace',
      expectedPluginId: 'resolved-demo',
      fetchImpl: artifactFetch,
    };
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const summary = await installResolvedMarketplacePlugin(
        svc,
        { marketplaceId: 'resolved-demo', expectedVersion: '2.0.0' },
        resolved,
      );
      expect(summary).toMatchObject({
        id: 'resolved-demo',
        version: '2.0.0',
        state: 'ok',
        origin: 'marketplace',
      });
      expect(artifactFetch).toHaveBeenCalledTimes(1);
      expect(catalogFetch).not.toHaveBeenCalled();
      const installed = JSON.parse(
        await readFile(path.join(home, 'plugins', 'installed.json'), 'utf8'),
      ) as InstalledFile;
      expect(installed.plugins[0]?.marketplaceSource).toBe(
        `sha256:${createHash('sha256').update(marketplaceSource).digest('hex')}`,
      );
      expect(installed.plugins[0]?.originalSource).toBe(resolved.source);
    } finally {
      host.dispose();
    }
  });

  it('rejects a pre-resolved marketplace artifact unavailable to the current client', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    await writeFile(
      path.join(home, 'plugins', 'availability.json'),
      JSON.stringify({
        version: 1,
        sources: {
          [pluginAvailabilitySourceKey('https://marketplace.example.test/catalog')]: {
            'desktop-only': {
              clients: ['desktop'],
              checkedAt: '2026-01-01T00:00:00.000Z',
            },
          },
        },
      }),
      'utf8',
    );
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(
        installResolvedMarketplacePlugin(
          svc,
          { marketplaceId: 'desktop-only' },
          {
            source: 'https://marketplace.example.test/desktop-only.zip',
            sha256sum: 'a'.repeat(64),
            catalogId: 'desktop-only',
            marketplaceSource: 'https://marketplace.example.test/catalog',
            origin: 'marketplace',
            expectedPluginId: 'desktop-only',
            fetchImpl: fetch,
          },
        ),
      ).rejects.toMatchObject({ code: 'validation.failed' });
    } finally {
      host.dispose();
    }
  });

  it('previews a listed local plugin without a digest or changing installed state', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const sourceRoot = await makePluginDir('local-preview', {
      version: '1.0.0',
      mcpServers: { local: { command: 'preview-must-not-run', args: [] } },
    });
    createdDirs.push(sourceRoot);
    const catalog = await writeMarketplaceCatalog(home, [
      { id: 'local-preview', source: sourceRoot, version: '1.0.0' },
    ]);
    const network = mock(async () => {
      throw new Error('Local preview must not use the network');
    });
    setGlobal('fetch', network);
    const env = { KIMI_CODE_PLUGIN_MARKETPLACE_URL: catalog };
    const host = makeHost(home, stubProviderService(), env);
    const marketplace = new PluginMarketplaceService(
      stubBootstrap(home, env),
      stubProviderService(),
      host.app.accessor.get(IRegionService),
    );
    const installedBefore = await readFile(path.join(home, 'plugins', 'installed.json'), 'utf8');
    try {
      const entry = (await marketplace.listMarketplace()).plugins[0]!;
      const svc = host.app.accessor.get(IPluginService);
      const preview = await svc.previewPlugin({
        marketplaceId: entry.id,
        expectedVersion: entry.version,
        expectedSha256: entry.sha256sum,
      });

      expect(preview.mcpServers).toEqual([
        expect.objectContaining({
          name: 'local',
          runtimeName: 'plugin-local-preview:local',
          command: 'preview-must-not-run',
        }),
      ]);
      expect(await svc.listPlugins()).toEqual([]);
      expect(await svc.enabledMcpServers()).toEqual({});
      expect(await readFile(path.join(home, 'plugins', 'installed.json'), 'utf8')).toBe(
        installedBefore,
      );
      expect(await readdir(path.join(home, 'plugins'))).not.toContain('managed');
      expect(network).not.toHaveBeenCalled();
    } finally {
      host.dispose();
    }
  });

  it('previews a custom ZIP entry without a catalog digest through the archive cache', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const sourceRoot = await makePluginDir('custom-zip-preview', {
      version: '1.0.0',
      mcpServers: { zipped: { command: 'preview-must-not-run', args: [] } },
    });
    createdDirs.push(sourceRoot);
    const buffer = await createZipFromDir(sourceRoot);
    const digest = createHash('sha256').update(buffer).digest('hex');
    const source = 'https://plugins.example.test/custom-zip-preview.zip';
    const catalog = await writeMarketplaceCatalog(home, [
      { id: 'custom-zip-preview', source, version: '1.0.0' },
    ]);
    const fetchMock = mock(async (input: Parameters<FetchLike>[0]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === source) return new Response(buffer);
      throw new Error(`Unexpected preview request: ${url}`);
    });
    setGlobal('fetch', fetchMock);
    const host = makeHost(home, stubProviderService(), {
      KIMI_CODE_PLUGIN_MARKETPLACE_URL: catalog,
    });
    try {
      const svc = host.app.accessor.get(IPluginService);
      const preview = await svc.previewPlugin({
        marketplaceId: 'custom-zip-preview',
        expectedVersion: '1.0.0',
      });

      expect(preview.mcpServers.map((server) => server.name)).toEqual(['zipped']);
      expect(await svc.listPlugins()).toEqual([]);
      expect(
        await readFile(path.join(home, 'plugins', 'cache', 'archives', `${digest}.zip`)),
      ).toEqual(Buffer.from(buffer));
    } finally {
      host.dispose();
    }
  });

  it('previews a listed GitHub ref using a commit-pinned archive and the shared digest cache', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const sourceRoot = await makePluginDir('github-preview', {
      version: '1.0.0',
      mcpServers: { repository: { command: 'preview-must-not-run', args: [] } },
    });
    createdDirs.push(sourceRoot);
    const buffer = await createZipFromDir(sourceRoot);
    const digest = createHash('sha256').update(buffer).digest('hex');
    const sha = '1111111111111111111111111111111111111111';
    const source = 'https://github.com/example/github-preview/tree/main';
    const pinnedSource = `https://codeload.github.com/example/github-preview/zip/${sha}`;
    const catalog = await writeMarketplaceCatalog(home, [
      { id: 'github-preview', source, version: '1.0.0' },
    ]);
    const artifactRequests: string[] = [];
    setGlobal(
      'fetch',
      mock(async (input: Parameters<FetchLike>[0]) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === 'https://github.com/example/github-preview/commits/main.atom') {
          return new Response(`<entry><id>tag:github.com,2008:Grit::Commit/${sha}</id></entry>`);
        }
        if (url === pinnedSource) {
          artifactRequests.push(url);
          return new Response(buffer);
        }
        throw new Error(`Unexpected GitHub preview request: ${url}`);
      }),
    );
    const host = makeHost(home, stubProviderService(), {
      KIMI_CODE_PLUGIN_MARKETPLACE_URL: catalog,
    });
    try {
      const svc = host.app.accessor.get(IPluginService);
      const input = { marketplaceId: 'github-preview', expectedVersion: '1.0.0' };
      const first = await svc.previewPlugin(input);
      const second = await svc.previewPlugin(input);

      expect(first.mcpServers.map((server) => server.name)).toEqual(['repository']);
      expect(second).toEqual(first);
      expect(artifactRequests).toEqual([pinnedSource]);
      expect(
        await readFile(path.join(home, 'plugins', 'cache', 'archives', `${digest}.zip`)),
      ).toEqual(Buffer.from(buffer));
      expect(await svc.listPlugins()).toEqual([]);
      expect(await persistedPluginIds(home)).toEqual([]);
      expect(await readdir(path.join(home, 'plugins'))).not.toContain('managed');
    } finally {
      host.dispose();
    }
  });

  it('keeps the manifest identity assertion for digest-less local previews', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const sourceRoot = await makePluginDir('different-plugin', {});
    createdDirs.push(sourceRoot);
    const catalog = await writeMarketplaceCatalog(home, [
      { id: 'expected-plugin', source: sourceRoot },
    ]);
    const host = makeHost(home, stubProviderService(), {
      KIMI_CODE_PLUGIN_MARKETPLACE_URL: catalog,
    });
    try {
      const error = await host.app.accessor
        .get(IPluginService)
        .previewPlugin({ marketplaceId: 'expected-plugin' })
        .then(
          () => undefined,
          (failure: unknown) => failure,
        );

      expect(error).toMatchObject({
        code: 'plugin.load_failed',
        details: { expectedPluginId: 'expected-plugin', actualPluginId: 'different-plugin' },
      });
      expect(await persistedPluginIds(home)).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('keeps version and displayed digest assertions before custom preview acquisition', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const sourceRoot = await makePluginDir('asserted-preview', { version: '2.0.0' });
    createdDirs.push(sourceRoot);
    const catalog = await writeMarketplaceCatalog(home, [
      { id: 'asserted-preview', source: sourceRoot, version: '2.0.0' },
    ]);
    const network = mock(async () => {
      throw new Error('Catalog assertion failures must not acquire an artifact');
    });
    setGlobal('fetch', network);
    const host = makeHost(home, stubProviderService(), {
      KIMI_CODE_PLUGIN_MARKETPLACE_URL: catalog,
    });
    try {
      const svc = host.app.accessor.get(IPluginService);
      for (const assertion of [{ expectedVersion: '1.0.0' }, { expectedSha256: 'a'.repeat(64) }]) {
        const error = await svc
          .previewPlugin({ marketplaceId: 'asserted-preview', ...assertion })
          .then(
            () => undefined,
            (failure: unknown) => failure,
          );
        expect(error).toMatchObject({ code: 'plugin.catalog_changed' });
      }
      expect(network).not.toHaveBeenCalled();
    } finally {
      host.dispose();
    }
  });

  it('continues rejecting downloaded bytes that differ from a displayed catalog digest', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const sourceRoot = await makePluginDir('digest-preview', {
      mcpServers: { invalid: { command: 'preview-must-not-run', args: [] } },
    });
    createdDirs.push(sourceRoot);
    const buffer = await createZipFromDir(sourceRoot);
    const actualDigest = createHash('sha256').update(buffer).digest('hex');
    const expectedDigest = 'a'.repeat(64);
    const source = 'https://plugins.example.test/digest-preview.zip';
    const catalog = await writeMarketplaceCatalog(home, [
      { id: 'digest-preview', source, sha256sum: expectedDigest },
    ]);
    setGlobal(
      'fetch',
      mock(async (input: Parameters<FetchLike>[0]) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === source) return new Response(buffer);
        throw new Error(`Unexpected digest preview request: ${url}`);
      }),
    );
    const host = makeHost(home, stubProviderService(), {
      KIMI_CODE_PLUGIN_MARKETPLACE_URL: catalog,
    });
    try {
      const svc = host.app.accessor.get(IPluginService);
      const error = await svc
        .previewPlugin({ marketplaceId: 'digest-preview', expectedSha256: expectedDigest })
        .then(
          () => undefined,
          (failure: unknown) => failure,
        );

      expect(error).toMatchObject({
        code: 'plugin.load_failed',
        details: { expectedSha256: expectedDigest, actualSha256: actualDigest },
      });
      expect(await svc.listPlugins()).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('does not admit digest-less or non-ZIP entries from a managed remote catalog', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const sourceRoot = await makePluginDir('managed-preview', {});
    createdDirs.push(sourceRoot);
    spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'test-only-marketplace-token',
    });
    let entry: Record<string, unknown> = {};
    setGlobal(
      'fetch',
      mock(async () =>
        Response.json({
          plugins: [
            {
              id: 'managed-preview',
              version: '1.0.0',
              distribution: { category: 'official' },
              platforms: ['linux'],
              ...entry,
            },
          ],
        }),
      ),
    );
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      for (const source of [
        'https://plugins.example.test/managed-preview.zip',
        sourceRoot,
        'https://github.com/example/managed-preview/tree/main',
      ]) {
        entry = { source };
        const error = await svc.previewPlugin({ marketplaceId: 'managed-preview' }).then(
          () => undefined,
          (failure: unknown) => failure,
        );
        expect(error).toMatchObject({ code: 'validation.failed' });
      }
      expect(await svc.listPlugins()).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('hides an installed plugin the cached catalog marks for another client', async () => {
    const home = await makeHome();
    const desktopOnly = await makePluginDir('desktop-only', {});
    const everywhere = await makePluginDir('everywhere', {});
    createdDirs.push(desktopOnly, everywhere);
    await writeInstalledFile(
      home,
      JSON.stringify({
        version: 1,
        plugins: [
          {
            ...installedFile('desktop-only', desktopOnly).plugins[0],
            origin: 'marketplace',
            catalogId: 'desktop-only',
          },
          {
            ...installedFile('everywhere', everywhere).plugins[0],
            origin: 'marketplace',
            catalogId: 'everywhere',
          },
        ],
      }),
    );
    await writeFile(
      path.join(home, 'plugins', 'availability.json'),
      JSON.stringify({
        version: 1,
        sources: {
          [pluginAvailabilitySourceKey('https://market.example/plugins/marketplace')]: {
            'desktop-only': {
              clients: ['desktop'],
              platforms: ['linux'],
              checkedAt: '2026-01-01T00:00:00.000Z',
            },
            everywhere: {
              clients: ['cli', 'desktop'],
              platforms: ['linux'],
              checkedAt: '2026-01-01T00:00:00.000Z',
            },
          },
        },
      }),
      'utf8',
    );
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const listed = await svc.listPlugins();
      expect(listed.map((plugin) => plugin.id)).toEqual(['everywhere']);
      await expect(svc.getPluginInfo({ id: 'desktop-only' })).resolves.toMatchObject({
        id: 'desktop-only',
      });
    } finally {
      host.dispose();
    }
  });

  it('suspends only the target plugin MCP servers across reloads and restores them on failure', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const root = await makePluginDir('cu-test', {
      mcpServers: { win: { command: 'example.exe', args: [] } },
    });
    const other = await makePluginDir('other-test', {
      mcpServers: { win: { command: 'other.exe', args: [] } },
    });
    createdDirs.push(root, other);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.installPlugin({ source: root });
      await svc.installPlugin({ source: other });
      const before = await svc.enabledMcpServers();
      const snapshots: string[][] = [];
      const listener = svc.onDidReload((event) => {
        event.waitUntil(
          svc.enabledMcpServers().then((servers) => {
            snapshots.push(Object.keys(servers));
          }),
        );
      });
      await expect(
        svc.withMcpServersSuspended('cu-test', async () => {
          expect(Object.keys(await svc.enabledMcpServers())).toEqual(['plugin-other-test:win']);
          expect(
            (await svc.mcpServerEntries()).find((entry) => entry.pluginId === 'cu-test')?.config
              .enabled,
          ).toBe(false);
          await svc.reloadPlugins();
          expect(Object.keys(await svc.enabledMcpServers())).toEqual(['plugin-other-test:win']);
          throw new Error('install failed');
        }),
      ).rejects.toThrow('install failed');
      expect(await svc.enabledMcpServers()).toEqual(before);
      expect(snapshots[0]).toEqual(['plugin-other-test:win']);
      expect(snapshots.at(-1)).toEqual(Object.keys(before));
      listener.dispose();
    } finally {
      host.dispose();
    }
  });

  it('keeps the original task error when restoring the suspended MCP servers fails', async () => {
    const home = await makeHome();
    const root = await makePluginDir('restore-fail', {
      mcpServers: { win: { command: 'example.exe', args: [] } },
    });
    createdDirs.push(root);
    await writeInstalledFile(home, JSON.stringify(installedFile('restore-fail', root)));
    const errors: unknown[] = [];
    const capturingLog: ILogService = {
      _serviceBrand: undefined,
      level: 'off',
      error: (_message: string, payload?: unknown) => {
        errors.push(payload);
      },
      warn: () => {},
      info: () => {},
      debug: () => {},
      child: () => capturingLog,
      setLevel: () => {},
      flush: async () => {},
    };
    const host = makeHost(home, stubProviderService(), {}, noopTelemetryService, capturingLog);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const internal = svc as unknown as { reloadAndNotify: () => Promise<unknown> };
      const original = internal.reloadAndNotify.bind(internal);
      let calls = 0;
      internal.reloadAndNotify = async () => {
        calls += 1;
        if (calls > 1) throw new Error('reload failed');
        return original();
      };

      const failure = await svc
        .withMcpServersSuspended('restore-fail', async () => {
          throw new Error('install failed');
        })
        .catch((error: unknown) => error);

      expect((failure as Error).message).toBe('install failed');
      expect(errors).toHaveLength(1);
    } finally {
      host.dispose();
    }
  });

  it('degrades consumption-plane reads to empty when installed.json is corrupt', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.pluginSkillRoots()).resolves.toEqual([]);
      await expect(svc.enabledSessionStarts()).resolves.toEqual([]);
      await expect(svc.enabledSystemPrompts()).resolves.toEqual([]);
      await expect(svc.enabledHooks()).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('resolves empty plugin MCP servers instead of failing when installed.json is corrupt', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.enabledMcpServers()).resolves.toEqual({});
      const failure = await svc.mcpServerEntries().catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: 'plugin.load_failed' });
    } finally {
      host.dispose();
    }
  });

  it('throws plugin.load_failed with a repair hint on management-plane calls when installed.json is corrupt', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const failure = await svc.listPlugins().catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: 'plugin.load_failed' });
      expect((failure as Error).message).toContain('installed.json');
      expect((failure as Error).message).toContain('/plugins reload');
    } finally {
      host.dispose();
    }
  });

  it('keeps the first load failure latched after the file is fixed', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.pluginSkillRoots()).resolves.toEqual([]);

      const pluginRoot = await makePluginDir('recovery-demo', {});
      createdDirs.push(pluginRoot);
      await writeInstalledFile(home, JSON.stringify(installedFile('recovery-demo', pluginRoot)));

      await expect(svc.listPlugins()).rejects.toMatchObject({ code: 'plugin.load_failed' });
      await expect(svc.pluginSkillRoots()).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('recovers the management plane through an explicit reload after the file is fixed', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const telemetry = new TelemetryService();
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      expect(svc.enabledPluginIds()).toBeUndefined();
      await expect(svc.listPlugins()).rejects.toMatchObject({ code: 'plugin.load_failed' });
      expect(svc.enabledPluginIds()).toBeUndefined();

      const pluginRoot = await makePluginDir('recovery-demo', {});
      createdDirs.push(pluginRoot);
      await writeInstalledFile(home, JSON.stringify(installedFile('recovery-demo', pluginRoot)));
      const reloads: ReloadSummary[] = [];
      svc.onDidReload(({ added, removed, errors }) => reloads.push({ added, removed, errors }));

      await expect(svc.reloadPlugins()).resolves.toEqual({
        added: ['recovery-demo'],
        removed: [],
        errors: [],
      });
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'recovery-demo' }),
      ]);
      expect(reloads).toEqual([{ added: ['recovery-demo'], removed: [], errors: [] }]);
      expect(svc.enabledPluginIds()).toEqual(['recovery-demo']);
    } finally {
      host.dispose();
    }
  });

  it('fires onDidReload after install / enable / disable / remove so workspace consumers refresh immediately', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('notify-demo', { description: 'demo plugin' });
    createdDirs.push(pluginRoot);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const reloads: ReloadSummary[] = [];
      svc.onDidReload((summary) => reloads.push(summary));

      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'notify-demo', enabled: false });
      await svc.setPluginEnabled({ id: 'notify-demo', enabled: true });
      await svc.removePlugin({ id: 'notify-demo' });

      expect(reloads).toHaveLength(4);
      await expect(svc.listPlugins()).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('fires onDidMutate after install / enable / disable / remove but not on an explicit reloadPlugins', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('mutate-demo', { description: 'demo plugin' });
    createdDirs.push(pluginRoot);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const mutations: PluginMutationSummary[] = [];
      svc.onDidMutate((summary) => mutations.push(summary));

      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'mutate-demo', enabled: false });
      await svc.setPluginEnabled({ id: 'mutate-demo', enabled: true });
      await svc.removePlugin({ id: 'mutate-demo' });
      expect(mutations).toHaveLength(4);
      expect(mutations.map((summary) => summary.mutation)).toEqual([
        { kind: 'install', id: 'mutate-demo' },
        { kind: 'disable', id: 'mutate-demo' },
        { kind: 'enable', id: 'mutate-demo' },
        { kind: 'remove', id: 'mutate-demo' },
      ]);

      await svc.reloadPlugins();
      expect(mutations).toHaveLength(4);
    } finally {
      host.dispose();
    }
  });

  it('tracks plugin enable and disable toggles', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('toggle-demo', {});
    createdDirs.push(pluginRoot);
    const telemetry = new TelemetryService();
    const events: TelemetryAppenderRecord[] = [];
    telemetry.addAppender({ track: (record) => events.push(record) });
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.installPlugin({ source: pluginRoot });
      expect(svc.enabledPluginIds()).toEqual(['toggle-demo']);
      writeInstalled.mockRejectedValueOnce(new Error('persist failed'));
      await expect(svc.setPluginEnabled({ id: 'toggle-demo', enabled: false })).rejects.toThrow(
        'persist failed',
      );
      expect(svc.enabledPluginIds()).toEqual(['toggle-demo']);
      expect(events).toEqual([]);
      await svc.setPluginEnabled({ id: 'toggle-demo', enabled: false });
      await svc.setPluginEnabled({ id: 'toggle-demo', enabled: true });
      await svc.removePlugin({ id: 'toggle-demo' });

      expect(events.map((record) => [record.event, record.properties])).toEqual([
        ['plugin_toggle', { plugin_id: 'toggle-demo', enabled: false, enabled_plugins: '' }],
        [
          'plugin_toggle',
          { plugin_id: 'toggle-demo', enabled: true, enabled_plugins: 'toggle-demo' },
        ],
      ]);
    } finally {
      host.dispose();
    }
  });

  it('reports committed plugin state on toggle events with canonical ids', async () => {
    const home = await makeHome();
    const pluginRoot = path.join(home, 'plugins', 'managed', 'alpha');
    await mkdir(pluginRoot, { recursive: true });
    await writeFile(path.join(pluginRoot, 'kimi.plugin.json'), '{"name":"alpha"}', 'utf8');
    await writeInstalledFile(home, JSON.stringify(installedFile('alpha', pluginRoot)));
    const telemetry = new TelemetryService();
    const events: TelemetryAppenderRecord[] = [];
    telemetry.addAppender({ track: (record) => events.push(record) });
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.listPlugins();
      await svc.setPluginEnabled({ id: 'ALPHA', enabled: false });
      await svc.setPluginEnabled({ id: 'alpha', enabled: true });
      await svc.removePlugin({ id: 'alpha' });

      expect(events.map((record) => [record.event, record.properties])).toEqual([
        ['plugin_toggle', { plugin_id: 'alpha', enabled: false, enabled_plugins: '' }],
        ['plugin_toggle', { plugin_id: 'alpha', enabled: true, enabled_plugins: 'alpha' }],
      ]);
    } finally {
      host.dispose();
    }
  });

  it('emits no toggle and reports committed state when a persisted toggle cannot reload', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('alpha', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('alpha', pluginRoot)));
    const telemetry = new TelemetryService();
    const events: TelemetryAppenderRecord[] = [];
    telemetry.addAppender({ track: (record) => events.push(record) });
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.listPlugins();
      readInstalled.mockRejectedValueOnce(new Error('reload failed'));

      await expect(svc.setPluginEnabled({ id: 'alpha', enabled: false })).rejects.toThrow(
        'reload failed',
      );
      expect(events).toEqual([]);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'alpha', enabled: false }),
      ]);
      expect(svc.enabledPluginIds()).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('reports only enabled, healthy plugin ids in sorted order after the initial load', async () => {
    const home = await makeHome();
    const installed: InstalledRecord[] = [];
    for (const id of ['zeta', 'disabled', 'alpha', 'broken']) {
      const root = await makePluginDir(id, id === 'broken' ? { name: 'invalid name' } : {});
      createdDirs.push(root);
      installed.push(...installedFile(id, root, id !== 'disabled').plugins);
    }
    await writeInstalledFile(home, JSON.stringify({ version: 1, plugins: installed }));
    const telemetry = new TelemetryService();
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.listPlugins();
      expect(svc.enabledPluginIds()).toEqual(['alpha', 'zeta']);
    } finally {
      host.dispose();
    }
  });

  it('records concurrent toggles in commit order without waiting for reload delivery', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('sequencing-demo', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('sequencing-demo', pluginRoot)));
    const telemetry = new TelemetryService();
    const events: TelemetryAppenderRecord[] = [];
    telemetry.addAppender({ track: (record) => events.push(record) });
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toHaveLength(1);

      const listenerCalled = deferred<void>();
      const gate = deferred<void>();
      let reloadCount = 0;
      svc.onDidReload((event) => {
        reloadCount++;
        if (reloadCount !== 1) return;
        listenerCalled.resolve(undefined);
        event.waitUntil(gate.promise);
      });

      const mutation = svc.setPluginEnabled({ id: 'sequencing-demo', enabled: false });
      let mutationSettled = false;
      void mutation.then(() => {
        mutationSettled = true;
      });
      await listenerCalled.promise;
      await svc.setPluginEnabled({ id: 'sequencing-demo', enabled: true });
      expect(mutationSettled).toBe(false);
      expect(
        events.map((record) => [
          record.properties['enabled'],
          record.properties['enabled_plugins'],
        ]),
      ).toEqual([
        [false, ''],
        [true, 'sequencing-demo'],
      ]);
      gate.resolve(undefined);
      await mutation;
      expect(mutationSettled).toBe(true);
    } finally {
      host.dispose();
    }
  });

  it('resolves a mutation only after reload listeners settle their waitUntil work', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('barrier-demo', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('barrier-demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toHaveLength(1);

      const listenerCalled = deferred<void>();
      const reconcileGate = deferred<void>();
      let reconciled = false;
      svc.onDidReload((event) => {
        listenerCalled.resolve(undefined);
        event.waitUntil(
          reconcileGate.promise.then(() => {
            reconciled = true;
          }),
        );
      });

      const mutation = svc.setPluginEnabled({ id: 'barrier-demo', enabled: false });
      let mutationSettled = false;
      void mutation.then(() => {
        mutationSettled = true;
      });
      await listenerCalled.promise;
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mutationSettled).toBe(false);

      reconcileGate.resolve(undefined);
      await mutation;
      expect(reconciled).toBe(true);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'barrier-demo', enabled: false }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('does not reject a mutation when a reload listener waitUntil promise rejects', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('tolerant-demo', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('tolerant-demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toHaveLength(1);
      spyOn(console, 'error').mockImplementation(() => {});
      svc.onDidReload((event) => {
        event.waitUntil(Promise.reject(new Error('workspace reconcile failed')));
      });

      await expect(
        svc.setPluginEnabled({ id: 'tolerant-demo', enabled: false }),
      ).resolves.toBeUndefined();
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'tolerant-demo', enabled: false }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('serves enabled plugin system-prompt sections on the consumption plane', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('prompt-demo', { systemPrompt: 'Always cite sources.' });
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('prompt-demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.enabledSystemPrompts()).resolves.toEqual([
        { pluginId: 'prompt-demo', content: 'Always cite sources.' },
      ]);
    } finally {
      host.dispose();
    }
  });

  it('keeps the last valid consumption snapshot after a reload failure', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('stable-demo', { skills: './skills/' });
    createdDirs.push(pluginRoot);
    await mkdir(path.join(pluginRoot, 'skills'));
    await writeInstalledFile(home, JSON.stringify(installedFile('stable-demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.pluginSkillRoots()).resolves.toEqual([
        expect.objectContaining({ plugin: expect.objectContaining({ id: 'stable-demo' }) }),
      ]);

      await writeInstalledFile(home, '{ not json');
      await expect(svc.reloadPlugins()).rejects.toMatchObject({ code: 'plugin.load_failed' });
      await expect(svc.listPlugins()).rejects.toMatchObject({ code: 'plugin.load_failed' });
      await expect(svc.pluginSkillRoots()).resolves.toEqual([
        expect.objectContaining({ plugin: expect.objectContaining({ id: 'stable-demo' }) }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('uses one initial plugin snapshot for concurrent readers', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('snapshot-demo', { skills: './skills/' });
    createdDirs.push(pluginRoot);
    await mkdir(path.join(pluginRoot, 'skills'));
    readInstalled.mockImplementationOnce(async () => installedFile('snapshot-demo', pluginRoot));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const [plugins, roots] = await Promise.all([svc.listPlugins(), svc.pluginSkillRoots()]);

      expect(plugins).toEqual([expect.objectContaining({ id: 'snapshot-demo' })]);
      expect(roots).toEqual([
        expect.objectContaining({
          plugin: expect.objectContaining({ id: 'snapshot-demo' }),
        }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('waits for a pending install before reading managed plugin files', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const downloadStarted = deferred<void>();
    const downloadResponse = deferred<Response>();
    setGlobal(
      'fetch',
      mock(() => {
        downloadStarted.resolve(undefined);
        return downloadResponse.promise;
      }) as FetchLike,
    );
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toEqual([]);

      const install = svc.installPlugin({ source: 'https://downloads.example.test/plugin.zip' });
      await downloadStarted.promise;

      const roots = svc.pluginSkillRoots();
      let rootsSettled = false;
      void roots.then(() => {
        rootsSettled = true;
      });
      await Promise.resolve();
      expect(rootsSettled).toBe(false);

      downloadResponse.resolve(new Response('not a zip archive', { status: 200 }));
      await expect(install).rejects.toThrow();
      await expect(roots).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('restores the previous managed copy when reinstall persistence fails', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const previousSource = await makePluginDir('demo', { version: '1.0.0' });
    const nextSource = await makePluginDir('demo', { version: '2.0.0' });
    createdDirs.push(previousSource, nextSource);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.installPlugin({ source: previousSource });
      const previous = await svc.getPluginInfo({ id: 'demo' });

      writeInstalled.mockRejectedValueOnce(new Error('persist failed'));
      await expect(svc.installPlugin({ source: nextSource })).rejects.toThrow('persist failed');

      await expect(svc.getPluginInfo({ id: 'demo' })).resolves.toEqual(
        expect.objectContaining({ root: previous.root, version: '1.0.0' }),
      );
      await expect(
        readFile(path.join(previous.root, 'kimi.plugin.json'), 'utf8'),
      ).resolves.toContain('"version":"1.0.0"');
      await expect(readdir(path.join(home, 'plugins', 'managed'))).resolves.toEqual(['demo']);
    } finally {
      host.dispose();
    }
  });

  it('does not block consumption reads while an update check is pending', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('github-demo', { skills: './skills/' });
    createdDirs.push(pluginRoot);
    await mkdir(path.join(pluginRoot, 'skills'));
    await writeInstalledFile(home, JSON.stringify(githubInstalledFile('github-demo', pluginRoot)));
    const lookupStarted = deferred<void>();
    const lookupResponse = deferred<Response>();
    setGlobal(
      'fetch',
      mock(() => {
        lookupStarted.resolve(undefined);
        return lookupResponse.promise;
      }) as FetchLike,
    );
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'github-demo' }),
      ]);

      const updates = svc.checkUpdates();
      await lookupStarted.promise;

      await expect(svc.pluginSkillRoots()).resolves.toEqual([
        expect.objectContaining({ plugin: expect.objectContaining({ id: 'github-demo' }) }),
      ]);

      lookupResponse.resolve(
        new Response(null, {
          status: 302,
          headers: {
            location: 'https://github.com/example/github-demo/releases/tag/v2.0.0',
          },
        }),
      );
      await expect(updates).resolves.toEqual([
        expect.objectContaining({ id: 'github-demo', updateAvailable: true }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('keeps an explicit reload result when the first load is still in flight', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('old-demo', {});
    createdDirs.push(pluginRoot);
    const firstRead = deferred<InstalledFile>();
    const firstReadStarted = deferred<void>();
    readInstalled.mockImplementationOnce(async () => {
      firstReadStarted.resolve(undefined);
      return firstRead.promise;
    });
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const reloads: ReloadSummary[] = [];
      svc.onDidReload(({ added, removed, errors }) => reloads.push({ added, removed, errors }));

      const firstList = svc.listPlugins();
      await firstReadStarted.promise;
      const reload = svc.reloadPlugins();
      firstRead.resolve(installedFile('old-demo', pluginRoot));

      await expect(firstList).resolves.toEqual([expect.objectContaining({ id: 'old-demo' })]);
      await expect(reload).resolves.toEqual({ added: [], removed: ['old-demo'], errors: [] });
      await expect(svc.listPlugins()).resolves.toEqual([]);
      await expect(persistedPluginIds(home)).resolves.toEqual([]);
      expect(reloads).toEqual([{ added: [], removed: ['old-demo'], errors: [] }]);
    } finally {
      host.dispose();
    }
  });

  it('keeps a queued removal when reload is already reading the installed file', async () => {
    const home = await makeHome();
    const pluginRoot = path.join(home, 'plugins', 'managed', 'demo');
    await mkdir(pluginRoot, { recursive: true });
    await writeFile(path.join(pluginRoot, 'kimi.plugin.json'), '{"name":"demo"}', 'utf8');
    await writeInstalledFile(home, JSON.stringify(installedFile('demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'demo', enabled: true }),
      ]);
      const reloadRead = deferred<InstalledFile>();
      const reloadReadStarted = deferred<void>();
      readInstalled.mockImplementationOnce(async () => {
        reloadReadStarted.resolve(undefined);
        return reloadRead.promise;
      });

      const reload = svc.reloadPlugins();
      await reloadReadStarted.promise;
      const remove = svc.removePlugin({ id: 'demo' });
      await Promise.resolve();
      reloadRead.resolve(installedFile('demo', pluginRoot));

      await expect(reload).resolves.toEqual({ added: [], removed: [], errors: [] });
      await expect(remove).resolves.toBeUndefined();
      await expect(svc.listPlugins()).resolves.toEqual([]);
      await expect(persistedPluginIds(home)).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('throws plugin.not_found from getPluginInfo for an unknown plugin', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.getPluginInfo({ id: 'nope' })).rejects.toMatchObject({
        code: 'plugin.not_found',
      });
    } finally {
      host.dispose();
    }
  });

  it('injects the managed Kimi endpoint env into stdio plugin MCP servers only', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(
      home,
      stubProviderService({
        [KIMI_CODE_PROVIDER_NAME]: {
          baseUrl: 'https://api.example.test/',
          oauth: { storage: 'file', key: 'kimi', oauthHost: 'https://auth.example.test' },
        },
      }),
    );
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: {
          finance: { command: 'finance-mcp', env: { CUSTOM: '1' } },
          docs: { url: 'https://example.test/mcp' },
        },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });

      const servers = await svc.enabledMcpServers();
      const managedRoot = path.join(home, 'plugins', 'managed', 'demo');
      expect(servers['plugin-demo:finance']).toEqual(
        expect.objectContaining({
          env: expect.objectContaining({
            KIMI_CODE_BASE_URL: 'https://api.example.test/',
            KIMI_CODE_OAUTH_HOST: 'https://auth.example.test',
            CUSTOM: '1',
            KIMI_CODE_HOME: home,
            KIMI_PLUGIN_ROOT: await realpath(managedRoot),
          }),
        }),
      );
      expect(JSON.stringify(servers['plugin-demo:docs'])).not.toContain('KIMI_CODE_BASE_URL');
    } finally {
      host.dispose();
    }
  });

  it('merges the managed Kimi endpoint env into stdio MCP server entries with provenance', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(
      home,
      stubProviderService({
        [KIMI_CODE_PROVIDER_NAME]: {
          baseUrl: 'https://api.example.test/',
          oauth: { storage: 'file', key: 'kimi', oauthHost: 'https://auth.example.test' },
        },
      }),
    );
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: {
          finance: { command: 'finance-mcp', env: { CUSTOM: '1' } },
          docs: { url: 'https://example.test/mcp' },
        },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginMcpServerEnabled({ id: 'demo', server: 'finance', enabled: false });

      const entries = await svc.mcpServerEntries();
      const managedRoot = await realpath(path.join(home, 'plugins', 'managed', 'demo'));
      const finance = entries.find((entry) => entry.name === 'plugin-demo:finance');
      expect(finance).toEqual(expect.objectContaining({ pluginId: 'demo', serverName: 'finance' }));
      expect(finance?.config).toEqual(
        expect.objectContaining({
          enabled: false,
          env: expect.objectContaining({
            KIMI_CODE_BASE_URL: 'https://api.example.test/',
            KIMI_CODE_OAUTH_HOST: 'https://auth.example.test',
            CUSTOM: '1',
            KIMI_CODE_HOME: home,
            KIMI_PLUGIN_ROOT: managedRoot,
          }),
        }),
      );
      const docs = entries.find((entry) => entry.name === 'plugin-demo:docs');
      expect(docs).toEqual(expect.objectContaining({ pluginId: 'demo', serverName: 'docs' }));
      expect(docs?.config.enabled).toBe(true);
      expect(JSON.stringify(docs?.config)).not.toContain('KIMI_CODE_BASE_URL');
    } finally {
      host.dispose();
    }
  });

  it('waits for provider config before injecting persisted managed endpoints', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const providerConfigs: Record<string, ProviderConfig> = {};
    const readyAccessed = deferred<void>();
    const readyGate = deferred<void>();
    const providers = stubProviderService(providerConfigs, readyGate.promise);
    Object.defineProperty(providers, 'ready', {
      get: () => {
        readyAccessed.resolve(undefined);
        return readyGate.promise;
      },
    });
    const host = makeHost(home, providers);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('ready-demo', {
        mcpServers: { finance: { command: 'finance-mcp' } },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });

      const servers = svc.enabledMcpServers();
      await readyAccessed.promise;
      providerConfigs[KIMI_CODE_PROVIDER_NAME] = {
        baseUrl: 'https://ready.example.test/',
        oauth: { storage: 'file', key: 'kimi', oauthHost: 'https://auth.ready.example.test' },
      };
      readyGate.resolve(undefined);

      await expect(servers).resolves.toMatchObject({
        'plugin-ready-demo:finance': {
          env: {
            KIMI_CODE_BASE_URL: 'https://ready.example.test/',
            KIMI_CODE_OAUTH_HOST: 'https://auth.ready.example.test',
          },
        },
      });
    } finally {
      host.dispose();
    }
  });

  it('prefers explicit KIMI_CODE_BASE_URL / KIMI_OAUTH_HOST env over the persisted provider', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(
      home,
      stubProviderService({
        [KIMI_CODE_PROVIDER_NAME]: {
          baseUrl: 'https://api.example.test',
          oauth: { storage: 'file', key: 'kimi', oauthHost: 'https://auth.example.test' },
        },
      }),
      {
        KIMI_CODE_BASE_URL: 'https://env.example.test/',
        KIMI_OAUTH_HOST: 'https://legacy.example.test',
      },
    );
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: { finance: { command: 'finance-mcp' } },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });

      const servers = await svc.enabledMcpServers();
      expect(servers['plugin-demo:finance']).toEqual(
        expect.objectContaining({
          env: expect.objectContaining({
            KIMI_CODE_BASE_URL: 'https://env.example.test',
            KIMI_CODE_OAUTH_HOST: 'https://legacy.example.test',
          }),
        }),
      );
    } finally {
      host.dispose();
    }
  });

  it('does not inject managed env when neither env nor the kimi provider supplies it', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: { finance: { command: 'finance-mcp', env: { CUSTOM: '1' } } },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });

      const servers = await svc.enabledMcpServers();
      const env = (servers['plugin-demo:finance'] as { env?: Record<string, string> }).env ?? {};
      expect(env['CUSTOM']).toBe('1');
      expect(env).not.toHaveProperty('KIMI_CODE_BASE_URL');
      expect(env).not.toHaveProperty('KIMI_CODE_OAUTH_HOST');
    } finally {
      host.dispose();
    }
  });
});
