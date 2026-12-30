import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { IPluginMarketplaceService, IPluginService } from '@moonshot-ai/agent-core-v2';
import {
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  OAuthError,
  OAuthUnauthorizedError,
  resolveKimiCodeOAuthRef,
} from '@moonshot-ai/kimi-code-account';
import { KIMI_REGION_PROFILES } from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import {
  removeDirectory,
  startFakeMcpHttpServer,
  startHttpFixture,
  zipArchive,
} from '@moonshot-ai/testkit/fixtures';
import { say, startFakeModel } from '@moonshot-ai/testkit/model';
import {
  createGitHubSource,
  serviceError,
  startKimiServices,
  type KimiEndpoint,
  type KimiServices,
  type PublishedPluginArchive,
  type ServiceRequest,
} from '@moonshot-ai/testkit/services';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { type RunningServer, startServer } from '../src/start';
import { isVisibleMarketplaceCapability } from '../src/routes/plugins';
import { authHeaders, bearerToken } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
  details?: unknown;
}

const GLOBAL_CATALOG_URL = `${KIMI_REGION_PROFILES.global.baseUrl}/plugins/marketplace`;

function fetchInputUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

function catalogEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'demo-plugin',
    displayName: 'Demo Plugin',
    version: '2.0.0',
    description: 'Demo description',
    homepage: 'https://example.test/demo',
    keywords: ['demo'],
    source: 'https://cdn.example.test/demo.zip',
    iconUrl: 'https://example.test/demo.png',
    sha256sum: 'a'.repeat(64),
    filename: 'demo-2.0.0.zip',
    cliDescription: 'Demo CLI description',
    platforms: ['macos', 'windows', 'linux'],
    distribution: {
      category: 'third_party',
      region: 'all',
      defaultInstall: false,
      weight: 1,
    },
    billing: 'free',
    ...overrides,
  };
}

interface Catalog {
  plugins: Array<Record<string, unknown>>;
}

interface DemoArtifact {
  readonly id?: string;
  readonly version?: string;
  readonly withCapabilities?: boolean;
  readonly host?: KimiServices;
  readonly requireToken?: boolean;
}

interface DemoArchive extends PublishedPluginArchive {
  readonly bytes: Uint8Array;
}

function createCatalog(): Catalog {
  return {
    plugins: [
      catalogEntry({
        distribution: { category: 'official', region: 'all', defaultInstall: false, weight: 100 },
      }),
      catalogEntry({
        id: 'third-party-plugin',
        displayName: 'Third Party',
        version: '3.1.0',
        source: 'https://cdn.example.test/third.zip',
      }),
      catalogEntry({
        id: 'relative-plugin',
        displayName: 'Relative',
        source: './plugins/relative.zip',
      }),
      catalogEntry({
        id: 'kimi-browser-extension',
        displayName: 'Kimi Browser Extension',
        source: 'https://cdn.example.test/kimi-browser-extension.zip',
        distribution: { category: 'official', weight: 1 },
      }),
      catalogEntry({
        id: 'kimi-cu',
        displayName: 'Kimi Computer Use',
        source: 'https://cdn.example.test/kimi-cu.zip',
        distribution: { category: 'official', weight: 1 },
      }),
      catalogEntry({
        id: 'kimi-cu-win',
        displayName: 'Kimi Computer Use for Windows',
        source: 'https://cdn.example.test/kimi-cu-win.zip',
        distribution: { category: 'official', weight: 1 },
      }),
      catalogEntry({
        id: 'meta-plugin',
        displayName: 'Metadata',
        description: 'Full description',
        shortDescription: 'Short description',
        longDescription: 'Long description',
        cliDescription: 'CLI description',
        locale: {
          defaultLocale: 'en-us',
          'zh-cn': { displayName: '本地化名称', shortDescription: '短介绍', longDescription: '完整介绍' },
        },
        distribution: { category: 'third_party', weight: 1, userLevel: 'pro' },
      }),
      catalogEntry({ id: 'cloud-only', platforms: ['cloud'] }),
      catalogEntry({ id: 'cloud-and-local', platforms: ['cloud', 'macos', 'windows', 'linux'] }),
      catalogEntry({
        id: 'cloud-and-unsupported',
        platforms: ['cloud', process.platform === 'darwin' ? 'windows' : 'macos'],
      }),
      catalogEntry({
        id: 'unsupported-platform',
        platforms: [process.platform === 'darwin' ? 'windows' : 'macos'],
      }),
    ],
  };
}

describe('server-v2 /api/v1 plugins', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;
  let custom = false;
  let services: KimiServices;
  let cdn: KimiServices;
  let catalogUrl: string;
  let catalog = createCatalog();
  let artifact: DemoArchive | undefined;
  const requestMarks = new Map<KimiServices, number>();
  const problemMarks = new Map<KimiServices, number>();
  const createdDirs: string[] = [];

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-plugins-'));
    services = await startKimiServices();
    cdn = await startKimiServices();
    catalogUrl = `${services.baseUrl}/plugins/marketplace`;
    await bootDefault();
  });

  async function bootDefault(): Promise<void> {
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
      pluginMarketplaceUrl: catalogUrl,
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = false;
  }

  beforeEach(async () => {
    artifact = undefined;
    serveCatalog(createCatalog());
    for (const host of [services, cdn]) {
      requestMarks.set(host, host.requests().length);
      problemMarks.set(host, host.problems().length);
    }
    await rm(join(home!, 'plugins', 'cache', 'archives'), { recursive: true, force: true });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    if (custom) {
      await server?.close();
      server = undefined;
      await bootDefault();
    }
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
    for (const host of [services, cdn]) {
      const problems = host.problems().slice(problemMarks.get(host) ?? 0);
      if (problems.length > 0) throw new Error(`The fake marketplace saw: ${problems.join('; ')}`);
    }
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    await services.close();
    await cdn.close();
    if (home !== undefined) {
      await removeDirectory(home);
      home = undefined;
    }
  });

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Envelope<T> }> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<T> };
  }

  function serveCatalog(next: Catalog): void {
    catalog = next;
    services.pluginMarketplace(next);
  }

  function requestsDuringTest(host: KimiServices, endpoint: KimiEndpoint): readonly ServiceRequest[] {
    const mark = requestMarks.get(host) ?? 0;
    return host.requests(endpoint).filter((request) => request.index >= mark);
  }

  function catalogRequests(): readonly ServiceRequest[] {
    return requestsDuringTest(services, 'plugin-marketplace');
  }

  function archiveRequests(host: KimiServices = cdn): readonly ServiceRequest[] {
    return requestsDuringTest(host, 'plugin-archive');
  }

  function headerOf(request: ServiceRequest | undefined, name: string): string | null {
    if (request === undefined) throw new Error('Expected a recorded request');
    return request.headers[name] ?? null;
  }

  function artifactDigest(): string {
    if (artifact === undefined) throw new Error('No artifact configured');
    return artifact.sha256;
  }

  async function makePluginDir(id: string, version: string, withCapabilities = false): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), `kimi-test-plugin-${id}-`));
    createdDirs.push(dir);
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({
        name: id,
        version,
        description: 'test plugin',
        interface: withCapabilities
          ? {
              shortDescription: 'test short description',
              longDescription: 'test long description',
              defaultLocale: 'zh-CN',
              locales: './locales/',
              mcpOverrides: {
                demo: {
                  displayName: 'Demo MCP',
                  description: 'Demo MCP description',
                  iconUrl: 'https://example.com/demo-mcp.png',
                },
              },
              skillOverrides: {
                'demo-skill': {
                  displayName: 'Demo Skill',
                  description: 'Demo skill override',
                },
              },
            }
          : {
              shortDescription: 'test short description',
              longDescription: 'test long description',
            },
        skills: withCapabilities ? ['./skills'] : undefined,
        mcpServers: withCapabilities
          ? { demo: { transport: 'stdio', command: 'node', args: ['server.js'] } }
          : undefined,
      }),
    );
    if (withCapabilities) {
      await mkdir(join(dir, 'locales'), { recursive: true });
      await writeFile(
        join(dir, 'locales', 'en-US.json'),
        JSON.stringify({
          mcpOverrides: {
            demo: {
              displayName: 'English MCP',
              description: 'English MCP description',
            },
          },
          skillOverrides: {
            'demo-skill': {
              displayName: 'English Skill',
              description: 'English skill description',
            },
          },
        }),
        'utf8',
      );
      await mkdir(join(dir, 'skills', 'demo-skill'), { recursive: true });
      await writeFile(
        join(dir, 'skills', 'demo-skill', 'SKILL.md'),
        '---\nname: demo-skill\ndescription: Demo skill\n---\n\nBody',
        'utf8',
      );
    }
    return dir;
  }

  function makeZip(
    id: string,
    version: string,
    description = 'test plugin',
    withCapabilities = false,
  ): Uint8Array {
    const manifest = JSON.stringify({
      name: id,
      version,
      description,
      interface: withCapabilities
        ? {
            defaultLocale: 'zh-CN',
            locales: './locales/',
            mcpOverrides: {
              demo: {
                displayName: 'Demo MCP',
                description: 'Demo MCP description',
                iconUrl: 'https://example.com/demo-mcp.png',
              },
            },
            skillOverrides: {
              'demo-skill': {
                displayName: 'Demo Skill',
                description: 'Demo skill override',
              },
            },
          }
        : undefined,
      skills: withCapabilities ? ['./skills'] : undefined,
      mcpServers: withCapabilities
        ? { demo: { transport: 'stdio', command: 'node', args: ['server.js'] } }
        : undefined,
    });
    if (!withCapabilities) return zipArchive({ 'kimi.plugin.json': manifest });
    return zipArchive({
      'kimi.plugin.json': manifest,
      'locales/en-US.json': JSON.stringify({
        mcpOverrides: {
          demo: {
            displayName: 'English MCP',
            description: 'English MCP description',
          },
        },
        skillOverrides: {
          'demo-skill': {
            displayName: 'English Skill',
            description: 'English skill description',
          },
        },
      }),
      'skills/demo-skill/SKILL.md': '---\nname: demo-skill\ndescription: Demo skill\n---\n\nBody',
    });
  }

  function publishArchive(host: KimiServices, name: string, bytes: Uint8Array, requireToken = false): DemoArchive {
    return { ...host.pluginArchive(name, bytes, { requireToken }), bytes };
  }

  function useDemoArtifact({
    id = 'demo-plugin',
    version = '2.0.0',
    withCapabilities = false,
    host = cdn,
    requireToken = false,
  }: DemoArtifact = {}): DemoArchive {
    const archive = publishArchive(host, `${id}-${version}.zip`, makeZip(id, version, 'test plugin', withCapabilities), requireToken);
    const entry = catalog.plugins[0]!;
    entry['version'] = version;
    entry['source'] = archive.url;
    entry['sha256sum'] = archive.sha256;
    artifact = archive;
    return archive;
  }

  it('installs, lists, disables, enables, and removes a custom plugin', async () => {
    const empty = await call<{ plugins: unknown[] }>('GET', '/api/v1/plugins');
    expect(empty.body.data.plugins).toEqual([]);

    const source = await makePluginDir('demo-plugin', '1.0.0');
    const installed = await call<{
      id: string;
      version: string;
      enabled: boolean;
      origin: string;
      catalog_id?: string;
      installed_at: string;
    }>('POST', '/api/v1/plugins', { source });
    expect(installed.body.code).toBe(0);
    expect(installed.body.data).toMatchObject({
      id: 'demo-plugin',
      version: '1.0.0',
      description: 'test plugin',
      short_description: 'test short description',
      long_description: 'test long description',
      enabled: true,
      origin: 'custom',
      installed_at: expect.any(String),
    });
    expect(installed.body.data.catalog_id).toBeUndefined();

    const list = await call<{ plugins: { id: string; enabled: boolean }[] }>(
      'GET',
      '/api/v1/plugins',
    );
    expect(list.body.data.plugins.map((p) => [p.id, p.enabled])).toEqual([['demo-plugin', true]]);

    expect((await call('POST', '/api/v1/plugins/demo-plugin:disable')).body.code).toBe(0);
    const afterDisable = await call<{ plugins: { enabled: boolean }[] }>('GET', '/api/v1/plugins');
    expect(afterDisable.body.data.plugins[0]?.enabled).toBe(false);
    expect((await call('POST', '/api/v1/plugins/demo-plugin:enable')).body.code).toBe(0);
    expect((await call('POST', '/api/v1/plugins/demo-plugin:remove')).body.code).toBe(0);
    expect((await call<{ plugins: unknown[] }>('GET', '/api/v1/plugins')).body.data.plugins).toEqual([]);
  });

  it('exposes error diagnostics in the plugin list when an installed plugin manifest breaks', async () => {
    const source = await makePluginDir('demo-plugin', '1.0.0');
    expect((await call('POST', '/api/v1/plugins', { source })).body.code).toBe(0);

    const installedManifest = join(home!, 'plugins', 'managed', 'demo-plugin', 'kimi.plugin.json');
    const originalManifest = await readFile(installedManifest, 'utf8');
    await writeFile(installedManifest, '{ invalid json', 'utf8');
    expect((await call('POST', '/api/v1/plugins:reload')).body.code).toBe(0);

    const list = await call<{
      plugins: Array<{
        id: string;
        state: string;
        has_errors: boolean;
        diagnostics?: Array<{ severity: string; message: string }>;
      }>;
    }>('GET', '/api/v1/plugins');
    const broken = list.body.data.plugins.find((plugin) => plugin.id === 'demo-plugin');
    expect(broken).toMatchObject({ state: 'error', has_errors: true });
    expect(broken?.diagnostics?.[0]?.severity).toBe('error');
    expect(broken?.diagnostics?.[0]?.message).toContain('Failed to parse');
    const detail = await call<{ diagnostics: unknown }>('GET', '/api/v1/plugins/demo-plugin');
    expect(detail.body.data.diagnostics).toEqual(broken?.diagnostics);

    await writeFile(installedManifest, originalManifest, 'utf8');
    expect((await call('POST', '/api/v1/plugins:reload')).body.code).toBe(0);
    const recovered = await call<{ plugins: Array<{ id: string; state: string }> }>('GET', '/api/v1/plugins');
    expect(recovered.body.data.plugins.find((plugin) => plugin.id === 'demo-plugin')?.state).toBe('ok');

    expect((await call('POST', '/api/v1/plugins/demo-plugin:remove')).body.code).toBe(0);
  });

  it('returns installed and marketplace capability details without installing', async () => {
    type CapabilityDetails = {
      skills: Array<{ name: string; display_name?: string; description?: string }>;
      mcp_servers: Array<{
        name: string;
        display_name?: string;
        description?: string;
        icon_url?: string;
        transport: string;
      }>;
    };
    const source = await makePluginDir('demo-plugin', '1.0.0', true);
    await call('POST', '/api/v1/plugins', { source });
    const info = await call<CapabilityDetails>('GET', '/api/v1/plugins/demo-plugin');
    expect(info.body.code).toBe(0);
    expect(info.body.data.skills).toEqual([
      { name: 'demo-skill', display_name: 'Demo Skill', description: 'Demo skill override' },
    ]);
    expect(info.body.data.mcp_servers).toHaveLength(1);
    expect(info.body.data.mcp_servers[0]).toMatchObject({
      name: 'demo',
      display_name: 'Demo MCP',
      description: 'Demo MCP description',
      icon_url: 'https://example.com/demo-mcp.png',
      transport: 'stdio',
    });
    const localizedInfo = await call<CapabilityDetails>(
      'GET',
      '/api/v1/plugins/demo-plugin?locale=en-US',
    );
    expect(localizedInfo.body.data.skills).toEqual([
      { name: 'demo-skill', display_name: 'English Skill', description: 'English skill description' },
    ]);
    expect(localizedInfo.body.data.mcp_servers[0]).toMatchObject({
      name: 'demo',
      display_name: 'English MCP',
      description: 'English MCP description',
      icon_url: 'https://example.com/demo-mcp.png',
      transport: 'stdio',
    });
    await call('POST', '/api/v1/plugins/demo-plugin:remove');

    useDemoArtifact({ withCapabilities: true });
    const preview = await call<CapabilityDetails>('POST', '/api/v1/plugins/preview', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
      locale: 'en-US',
    });
    expect(preview.body.code).toBe(0);
    expect(preview.body.data.skills).toEqual([
      { name: 'demo-skill', display_name: 'English Skill', description: 'English skill description' },
    ]);
    expect(preview.body.data.mcp_servers).toHaveLength(1);
    expect(preview.body.data.mcp_servers[0]).toMatchObject({
      name: 'demo',
      display_name: 'English MCP',
      description: 'English MCP description',
      icon_url: 'https://example.com/demo-mcp.png',
      transport: 'stdio',
    });
    const installed = await call<{ plugins: unknown[] }>('GET', '/api/v1/plugins');
    expect(installed.body.data.plugins).toEqual([]);
  });

  it('returns declared hooks in installed details and source preview', async () => {
    type HookDetails = {
      hooks?: Array<{ event: string; matcher?: string; command: string; timeout?: number }>;
    };
    const source = await makePluginDir('hooks-plugin', '1.0.0');
    const manifestPath = join(source, 'kimi.plugin.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    const hooks = [
      { event: 'PreToolUse', matcher: 'Bash', command: 'node ./hooks/check.mjs', timeout: 5 },
      { event: 'SessionStart', command: './hooks/context.sh' },
    ];
    await writeFile(manifestPath, JSON.stringify({ ...manifest, hooks }), 'utf8');

    const preview = await call<HookDetails>('POST', '/api/v1/plugins/preview', { source });
    expect(preview.body.code).toBe(0);
    expect(preview.body.data.hooks).toEqual(hooks);

    await call('POST', '/api/v1/plugins', { source });
    const info = await call<HookDetails>('GET', '/api/v1/plugins/hooks-plugin');
    expect(info.body.code).toBe(0);
    expect(info.body.data.hooks).toEqual(hooks);
    await call('POST', '/api/v1/plugins/hooks-plugin:remove');
  });

  it('omits raw plugin manifests and MCP secrets from detail responses', async () => {
    const source = await makePluginDir('demo-plugin', '1.0.0', true);
    const manifestPath = join(source, 'kimi.plugin.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    manifest.mcpServers['demo'] = {
      transport: 'stdio',
      command: 'node',
      env: { TOKEN: 'env-secret' },
    };
    manifest.mcpServers['remote'] = {
      transport: 'http',
      url: 'https://mcp.example.test',
      headers: { Authorization: 'header-secret' },
    };
    await writeFile(manifestPath, JSON.stringify(manifest));
    await call('POST', '/api/v1/plugins', { source });

    const info = await call<unknown>('GET', '/api/v1/plugins/demo-plugin');

    expect(info.body.code).toBe(0);
    expect(info.body.data).not.toHaveProperty('manifest');
    expect(JSON.stringify(info.body.data)).not.toContain('env-secret');
    expect(JSON.stringify(info.body.data)).not.toContain('header-secret');
  });

  it('rejects invalid actions and ambiguous install input', async () => {
    expect((await call('POST', '/api/v1/plugins/demo-plugin')).body.code).toBe(40001);
    expect((await call('POST', '/api/v1/plugins/demo-plugin:explode')).body.code).toBe(40001);
    expect((await call('POST', '/api/v1/plugins/nope:remove')).body.code).toBe(40419);
    expect((await call('POST', '/api/v1/plugins', { source: '' })).body.code).toBe(40001);
    expect((await call('POST', '/api/v1/plugins', { marketplace_id: 'missing-plugin' })).body.code).toBe(40419);
    expect(
      (
        await call('POST', '/api/v1/plugins', {
          source: '/tmp/demo',
          marketplace_id: 'demo-plugin',
          expected_version: '2.0.0',
        })
      ).body.code,
    ).toBe(40001);
    expect(
      (await call('POST', '/api/v1/plugins', { marketplace_id: 'demo-plugin' })).body.code,
    ).toBe(40001);
  });

  it('fans out invalidated over WS on install and remove', async () => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/api/v1/ws`, [
      `kimi-code.bearer.${bearerToken(server!)}`,
    ]);
    const types: string[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      ws.on('message', (data: Buffer) => {
        const frame = JSON.parse(data.toString('utf8')) as { type?: string };
        if (frame.type !== undefined) types.push(frame.type);
      });
      const source = await makePluginDir('demo-plugin', '1.0.0');
      await call('POST', '/api/v1/plugins', { source, overwrite: true });
      await vi.waitFor(() => expect(types).toContain('invalidated'));
      await call('POST', '/api/v1/plugins/demo-plugin:remove');
      await vi.waitFor(() => {
        expect(types.filter((type) => type === 'invalidated').length).toBeGreaterThanOrEqual(2);
      });
    } finally {
      ws.close();
    }
  });

  it('maps client-fixable install input errors to 4xx, never 50001', async () => {
    expect((await call('POST', '/api/v1/plugins', { source: 'relative/dir' })).body.code).toBe(40001);
    expect(
      (await call('POST', '/api/v1/plugins', { source: join(home!, 'no-such-plugin-dir') })).body.code,
    ).toBe(40409);
    const noManifest = await mkdtemp(join(tmpdir(), 'kimi-no-manifest-'));
    createdDirs.push(noManifest);
    expect((await call('POST', '/api/v1/plugins', { source: noManifest })).body.code).toBe(40001);
  });

  it('isolates marketplace and shared installs by server surface/client and reconciles catalog changes', async () => {
    catalog.plugins[0]!['clients'] = ['desktop'];
    catalog.plugins.push(catalogEntry({ id: 'cli-only', clients: ['cli'] }));
    useDemoArtifact();

    const webMarketplace = await call<{ entries: Array<{ id: string }> }>(
      'GET',
      '/api/v1/plugins/marketplace',
    );
    expect(webMarketplace.body.data.entries.map((entry) => entry.id)).toContain('demo-plugin');
    expect(webMarketplace.body.data.entries.map((entry) => entry.id)).not.toContain('cli-only');

    const bootTui = async (): Promise<void> => {
      await server?.close();
      server = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        surface: 'tui',
        host: '127.0.0.1',
        port: 0,
        homeDir: home!,
        logLevel: 'silent',
        pluginMarketplaceUrl: catalogUrl,
      });
      base = `http://127.0.0.1:${server.port}`;
      custom = true;
    };

    await bootTui();
    const tuiMarketplace = await call<{ entries: Array<{ id: string }> }>(
      'GET',
      '/api/v1/plugins/marketplace',
    );
    expect(tuiMarketplace.body.data.entries.map((entry) => entry.id)).not.toContain('demo-plugin');
    expect(tuiMarketplace.body.data.entries.map((entry) => entry.id)).toContain('cli-only');
    const rejected = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });
    expect(rejected.body.code).toBe(40001);

    await server?.close();
    await bootDefault();
    const installed = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });
    expect(installed.body.code).toBe(0);
    expect((await call<{ plugins: Array<{ id: string }> }>('GET', '/api/v1/plugins'))
      .body.data.plugins.map((plugin) => plugin.id)).toContain('demo-plugin');

    await bootTui();
    expect((await call<{ plugins: Array<{ id: string }> }>('GET', '/api/v1/plugins'))
      .body.data.plugins.map((plugin) => plugin.id)).not.toContain('demo-plugin');

    const runtimeReload = vi.fn();
    server!.core.accessor.get(IPluginService).onDidReload(runtimeReload);
    catalog.plugins[0]!['clients'] = ['desktop', 'cli'];
    await call('GET', '/api/v1/plugins/marketplace');
    expect(runtimeReload).toHaveBeenCalledTimes(1);
    expect((await call<{ plugins: Array<{ id: string }> }>('GET', '/api/v1/plugins'))
      .body.data.plugins.map((plugin) => plugin.id)).toContain('demo-plugin');
    await call('GET', '/api/v1/plugins/marketplace');
    expect(runtimeReload).toHaveBeenCalledTimes(1);

    catalog.plugins[0]!['clients'] = ['desktop'];
    await call('GET', '/api/v1/plugins/marketplace');
    expect(runtimeReload).toHaveBeenCalledTimes(2);
    expect((await call<{ plugins: Array<{ id: string }> }>('GET', '/api/v1/plugins'))
      .body.data.plugins.map((plugin) => plugin.id)).not.toContain('demo-plugin');

    catalog.plugins[0]!['clients'] = ['desktop', 'cli'];
    await call('GET', '/api/v1/plugins/marketplace');
    expect(runtimeReload).toHaveBeenCalledTimes(3);
    expect((await call<{ plugins: Array<{ id: string }> }>('GET', '/api/v1/plugins'))
      .body.data.plugins.map((plugin) => plugin.id)).toContain('demo-plugin');
    expect((await call('POST', '/api/v1/plugins/demo-plugin:remove')).body.code).toBe(0);
  });

  it('serves new-protocol metadata with live install state and platform filtering', async () => {
    const before = await call<{
      entries: Array<{
        id: string;
        classification: string;
        source: string;
        platforms?: string[];
        distribution?: { weight?: number; user_level?: string };
        locale?: Record<string, unknown>;
        billing?: string;
        installed?: { version?: string; enabled: boolean };
        update_available?: boolean;
        capability_id?: string;
      }>;
    }>('GET', '/api/v1/plugins/marketplace');
    expect(before.body.code).toBe(0);
    const ids = before.body.data.entries.map((entry) => entry.id);
    expect(ids).toEqual([
      'demo-plugin',
      'third-party-plugin',
      'relative-plugin',
      'kimi-browser-extension',
      'kimi-cu',
      'kimi-cu-win',
      'meta-plugin',
      'cloud-only',
      'cloud-and-local',
    ]);
    expect(before.body.data.entries[0]).toMatchObject({
      classification: 'official',
      distribution: { weight: 100 },
      platforms: ['darwin', 'win32', 'linux'],
    });
    expect(before.body.data.entries[1]?.distribution?.weight).toBe(1);
    expect(before.body.data.entries.find((entry) => entry.id === 'relative-plugin')?.source).toBe(
      new URL('./plugins/relative.zip', catalogUrl).href,
    );
    expect(before.body.data.entries.find((entry) => entry.id === 'meta-plugin')).toMatchObject({
      short_description: 'Short description',
      long_description: 'Long description',
      default_locale: 'en-us',
      locale: {
        default_locale: 'en-us',
        'zh-cn': { display_name: '本地化名称', short_description: '短介绍', long_description: '完整介绍' },
      },
      billing: 'free',
      distribution: { user_level: 'pro' },
    });
    expect(before.body.data.entries.find((entry) => entry.id === 'kimi-browser-extension')?.capability_id).toBeUndefined();

    useDemoArtifact({ version: '1.0.0' });
    await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '1.0.0',
      expected_sha256: artifactDigest(),
    });
    catalog.plugins[0]!['version'] = '2.0.0';
    const after = await call<{
      entries: Array<{
        id: string;
        installed?: { version?: string; enabled: boolean };
        update_available?: boolean;
      }>;
    }>('GET', '/api/v1/plugins/marketplace');
    expect(after.body.data.entries.find((entry) => entry.id === 'demo-plugin')).toMatchObject({
      installed: { version: '1.0.0', enabled: true },
      update_available: true,
    });
    await call('POST', '/api/v1/plugins/demo-plugin:remove');
  });

  it('does not associate same-ID custom installs but keeps legacy unknown matching', async () => {
    const source = await makePluginDir('demo-plugin', '1.0.0');
    await call('POST', '/api/v1/plugins', { source });
    const response = await call<{
      entries: Array<{
        id: string;
        installed?: { version?: string; enabled: boolean };
        update_available?: boolean;
      }>;
    }>('GET', '/api/v1/plugins/marketplace');
    const customEntry = response.body.data.entries.find((entry) => entry.id === 'demo-plugin');
    expect(customEntry).not.toHaveProperty('installed');
    expect(customEntry).not.toHaveProperty('update_available');

    const installedPath = join(home!, 'plugins', 'installed.json');
    const installedFile = JSON.parse(await readFile(installedPath, 'utf8')) as {
      plugins: Array<Record<string, unknown>>;
    };
    installedFile.plugins[0]!['origin'] = 'unknown';
    await writeFile(installedPath, JSON.stringify(installedFile));
    await server!.core.accessor.get(IPluginService).reloadPlugins();

    const legacy = await call<{
      entries: Array<{
        id: string;
        installed?: { version?: string; enabled: boolean };
        update_available?: boolean;
      }>;
    }>('GET', '/api/v1/plugins/marketplace');
    expect(legacy.body.data.entries.find((entry) => entry.id === 'demo-plugin')).toMatchObject({
      installed: { version: '1.0.0', enabled: true },
      update_available: true,
    });
  });

  it('rejects invalid new-protocol catalogs', async () => {
    serveCatalog({ plugins: [{ id: 'bad', displayName: 'Bad', source: '   ' }] });
    const missing = await call('GET', '/api/v1/plugins/marketplace');
    expect(missing.body.code).toBe(50001);
    expect(missing.body.msg).toContain('unavailable');

    serveCatalog({
      plugins: [catalogEntry({ distribution: { category: 'curated' } })],
    });
    const category = await call('GET', '/api/v1/plugins/marketplace');
    expect(category.body.code).toBe(50001);
    expect(category.body.msg).toContain('distribution.category');
  });

  it('treats the explicitly marked dev catalog as the default capability catalog', async () => {
    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', catalogUrl);
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_FROM_DEV_SERVER', '1');
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const { body } = await call<{ entries: Array<{ id: string; capability_id?: string }> }>(
      'GET',
      '/api/v1/plugins/marketplace',
    );
    expect(body.code).toBe(0);
    expect(
      body.data.entries.find((entry) => entry.id === 'kimi-browser-extension')?.capability_id,
    ).toBe('kimi-webbridge');
    const expectedCuId =
      process.platform === 'darwin'
        ? 'kimi-cu'
        : process.platform === 'win32' && process.arch === 'x64'
          ? 'kimi-cu-win'
          : undefined;
    const cuIds = body.data.entries
      .map((entry) => entry.id)
      .filter((id) => id === 'kimi-cu' || id === 'kimi-cu-win');
    expect(cuIds).toEqual(expectedCuId === undefined ? [] : [expectedCuId]);
    if (expectedCuId === undefined) return;
    expect(
      body.data.entries.find((entry) => entry.id === expectedCuId)?.capability_id,
    ).toBe('kimi-cu');

    const cuSource = await makePluginDir(expectedCuId, '0.5.4');
    await call('POST', '/api/v1/plugins', { source: cuSource });
    const after = await call<{
      entries: Array<{ id: string; installed?: { version?: string } }>;
    }>('GET', '/api/v1/plugins/marketplace');
    expect(
      after.body.data.entries.find((entry) => entry.id === expectedCuId)?.installed?.version,
    ).toBe('0.5.4');
    await call('POST', `/api/v1/plugins/${expectedCuId}:remove`);
  });

  it('maps the canonical WebBridge entry and projects legacy installed state', async () => {
    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', catalogUrl);
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_FROM_DEV_SERVER', '1');
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;
    catalog.plugins.push(
      catalogEntry({
        id: 'kimi-webbridge',
        source: 'https://cdn.example.test/legacy-webbridge.zip',
        distribution: { category: 'official', weight: 1 },
      }),
    );
    const legacySource = await makePluginDir('kimi-webbridge', '1.0.0');
    await call('POST', '/api/v1/plugins', { source: legacySource });

    const { body } = await call<{
      entries: Array<{
        id: string;
        capability_id?: string;
        installed?: { version?: string; enabled: boolean };
        update_available?: boolean;
      }>;
    }>('GET', '/api/v1/plugins/marketplace');

    expect(body.code).toBe(0);
    expect(body.data.entries.map((entry) => entry.id)).not.toContain('kimi-webbridge');
    expect(body.data.entries.find((entry) => entry.id === 'kimi-browser-extension')).toMatchObject({
      capability_id: 'kimi-webbridge',
      installed: { version: '1.0.0', enabled: true },
      update_available: true,
    });

    catalog.plugins = catalog.plugins.filter((entry) => entry['id'] !== 'kimi-browser-extension');
    const legacyOnly = await call<{ entries: Array<{ id: string }> }>(
      'GET',
      '/api/v1/plugins/marketplace',
    );
    expect(legacyOnly.body.code).toBe(0);
    expect(legacyOnly.body.data.entries.map((entry) => entry.id)).not.toContain('kimi-webbridge');
    const rejected = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'kimi-webbridge',
      expected_version: '1.0.0',
    });
    expect(rejected.body.code).toBe(40001);
    expect(rejected.body.msg).toContain('install "kimi-browser-extension" instead');

    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_FROM_DEV_SERVER', undefined);
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    const customLegacyOnly = await call<{ entries: Array<{ id: string }> }>(
      'GET',
      '/api/v1/plugins/marketplace',
    );
    expect(customLegacyOnly.body.code).toBe(0);
    expect(customLegacyOnly.body.data.entries.map((entry) => entry.id)).not.toContain(
      'kimi-webbridge',
    );
    await call('POST', '/api/v1/plugins/kimi-webbridge:remove');
  });

  it('maps an unreachable custom marketplace to a catalog error', async () => {
    const currentFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (String(input) === catalogUrl) throw new Error('network down');
        return currentFetch(input as never, init);
      }),
    );
    const { body } = await call('GET', '/api/v1/plugins/marketplace');
    expect(body.code).toBe(50001);
    expect(body.msg).toContain('unavailable');
  });

  it('reads local new-protocol catalogs from plain paths and file URLs', async () => {
    await server?.close();
    const catalogDir = await mkdtemp(join(tmpdir(), 'kimi-local-catalog-'));
    createdDirs.push(catalogDir);
    const fileUrlPluginPath = join(catalogDir, 'plugins', 'file.zip');
    const localCatalog = {
      plugins: [
        catalogEntry({ id: 'local-plugin', source: './zips/local.zip' }),
        catalogEntry({ id: 'file-url-plugin', source: pathToFileURL(fileUrlPluginPath).href }),
      ],
    };
    await writeFile(join(catalogDir, 'marketplace.json'), JSON.stringify(localCatalog));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
      pluginMarketplaceUrl: pathToFileURL(join(catalogDir, 'marketplace.json')).href,
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const { body } = await call<{ entries: Array<{ id: string; source: string }> }>(
      'GET',
      '/api/v1/plugins/marketplace',
    );
    expect(body.code).toBe(0);
    expect(body.data.entries).toEqual([
      expect.objectContaining({
        id: 'local-plugin',
        source: join(catalogDir, 'zips', 'local.zip'),
      }),
      expect.objectContaining({ id: 'file-url-plugin', source: fileUrlPluginPath }),
    ]);
  });

  it('expands tilde paths in local catalogs and entry sources', async () => {
    await server?.close();
    const fakeHome = await mkdtemp(join(tmpdir(), 'kimi-tilde-home-'));
    createdDirs.push(fakeHome);
    await writeFile(
      join(fakeHome, 'marketplace.json'),
      JSON.stringify({
        plugins: [
          catalogEntry({ id: 'tilde-plugin', source: 'https://example.test/t.zip' }),
          catalogEntry({ id: 'tilde-entry-plugin', source: '~/plugins/t.zip' }),
          ...(sep === '\\' ? [catalogEntry({ id: 'backslash-entry-plugin', source: '~\\plugins\\b.zip' })] : []),
        ],
      }),
    );
    vi.stubEnv('HOME', fakeHome);
    vi.stubEnv('USERPROFILE', fakeHome);
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
      pluginMarketplaceUrl: '~/marketplace.json',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const { body } = await call<{ entries: Array<{ id: string; source: string }> }>(
      'GET',
      '/api/v1/plugins/marketplace',
    );
    expect(body.code).toBe(0);
    expect(body.data.entries.map((entry) => entry.source)).toEqual([
      'https://example.test/t.zip',
      join(fakeHome, 'plugins', 't.zip'),
      ...(sep === '\\' ? [join(fakeHome, 'plugins', 'b.zip')] : []),
    ]);
  });

  it('installs a minimal local-directory marketplace entry', async () => {
    const source = await makePluginDir('local-plugin', '1.0.0');
    serveCatalog({ plugins: [{ id: 'local-plugin', source }] });

    const installed = await call<{ id: string; origin: string; source: string }>(
      'POST',
      '/api/v1/plugins',
      { marketplace_id: 'local-plugin' },
    );

    expect(installed.body.code).toBe(0);
    expect(installed.body.data).toMatchObject({
      id: 'local-plugin',
      origin: 'marketplace',
      source: 'local-path',
    });
    await call('POST', '/api/v1/plugins/local-plugin:remove');
  });

  it('rejects an expected version when the raw catalog omits its version', async () => {
    const source = await makePluginDir('local-plugin', '1.0.0');
    serveCatalog({ plugins: [{ id: 'local-plugin', source }] });

    const installed = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'local-plugin',
      expected_version: '1.0.0',
    });

    expect(installed.body.code).toBe(40934);
    expect(installed.body.msg).toContain('refresh the catalog');
    expect((await call('GET', '/api/v1/plugins/local-plugin')).body.code).toBe(40419);
  });

  it('installs a GitHub marketplace entry without requiring an archive digest', async () => {
    const buffer = makeZip('github-plugin', '1.0.0');
    const sha = '1111111111111111111111111111111111111111';
    serveCatalog({
      plugins: [{ id: 'github-plugin', source: 'https://github.com/example/repo/tree/v1' }],
    });
    const github = createGitHubSource({ repository: 'example/repo', ref: 'v1', commits: [sha], archive: buffer });
    const currentFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = fetchInputUrl(input);
      if (url.startsWith('https://github.com/') || url.startsWith('https://codeload.github.com/')) {
        return github.fetch(input, init);
      }
      return currentFetch(input, init);
    }));

    const installed = await call<{ id: string; origin: string; source: string }>(
      'POST',
      '/api/v1/plugins',
      { marketplace_id: 'github-plugin' },
    );

    github.verify();
    expect(github.downloads).toEqual([`/example/repo/zip/${sha}`]);
    expect(installed.body.code).toBe(0);
    expect(installed.body.data).toMatchObject({
      id: 'github-plugin',
      origin: 'marketplace',
      source: 'github',
    });
    await call('POST', '/api/v1/plugins/github-plugin:remove');
  });

  it('requires the displayed digest when installing a digest-bearing ZIP', async () => {
    useDemoArtifact();

    const result = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
    });

    expect(result.body.code).toBe(40001);
    expect(result.body.msg).toContain('displayed SHA-256');
    expect(archiveRequests()).toEqual([]);
  });

  it.each(['local', 'zip'])('restores a broken %s plugin from its original source on explicit reload', async (kind) => {
    const id = 'restore-demo';
    const source = kind === 'local'
      ? await makePluginDir(id, '1.0.0')
      : publishArchive(cdn, `${id}.zip`, makeZip(id, '1.0.0')).url;
    expect((await call('POST', '/api/v1/plugins', { source })).body.code).toBe(0);
    await writeFile(join(home!, 'plugins', 'managed', id, 'kimi.plugin.json'), '{ broken');
    expect((await call('POST', '/api/v1/plugins:reload')).body.code).toBe(0);
    const info = async () => (await call('GET', `/api/v1/plugins/${id}`)).body.data;
    expect(await info()).toMatchObject({ id, state: 'error' });
    expect((await call('POST', `/api/v1/plugins/${id}:reload`, {})).body.code).toBe(0);
    expect(await info()).toMatchObject({ id, state: 'ok', version: '1.0.0' });
    expect((await call('POST', `/api/v1/plugins/${id}:remove`)).body.code).toBe(0);
  });

  it('checks a custom ZIP for a newer version and installs only the confirmed update target', async () => {
    const id = 'zip-update';
    const publish = (version: string) => publishArchive(cdn, `${id}.zip`, makeZip(id, version)).url;
    const source = publish('1.0.0');
    const check = () => call('POST', `/api/v1/plugins/${id}/check-update`);
    const installed = await call('POST', '/api/v1/plugins', { source });
    expect(installed.body).toMatchObject({ code: 0, data: { id, version: '1.0.0', can_check_updates: true } });
    const current = await check();
    expect(current.body.code).toBe(0);
    expect(current.body.data).toEqual({});

    publish('2.0.0');
    const available = await check();
    expect(available.body.code).toBe(0);
    expect(available.body.data).toEqual({ version: '2.0.0' });
    const update = { source, update_target: { id, version: '2.0.0' } };
    expect((await call('POST', '/api/v1/plugins', update)).body.code).toBe(40947);
    const updated = await call('POST', '/api/v1/plugins', { ...update, overwrite: true });
    expect(updated.body).toMatchObject({ code: 0, data: { id, version: '2.0.0' } });

    publish('3.0.0');
    expect((await call('POST', '/api/v1/plugins', { ...update, overwrite: true })).body.code).toBe(40001);
    expect((await call('GET', `/api/v1/plugins/${id}`)).body.data).toMatchObject({ version: '2.0.0' });
    expect((await call('POST', `/api/v1/plugins/${id}:remove`)).body.code).toBe(0);
    expect((await check()).body.code).toBe(40419);
  });

  it('rejects a custom install with a duplicate plugin id unless overwrite is true', async () => {
    const first = await makePluginDir('dup-plugin', '1.0.0');
    const second = await makePluginDir('dup-plugin', '2.0.0');

    const installed = await call<{ id: string; version?: string }>('POST', '/api/v1/plugins', { source: first });
    expect(installed.body.code).toBe(0);

    const conflict = await call<null>('POST', '/api/v1/plugins', { source: second });
    expect(conflict.body.code).toBe(40947);
    expect((conflict.body as { details?: unknown }).details).toEqual({
      plugin_id: 'dup-plugin',
      display_name: 'dup-plugin',
      incoming_display_name: 'dup-plugin',
      incoming_version: '2.0.0',
    });

    const overwritten = await call<{ id: string; version?: string }>('POST', '/api/v1/plugins', {
      source: second,
      overwrite: true,
    });
    expect(overwritten.body.code).toBe(0);
    expect(overwritten.body.data).toMatchObject({ id: 'dup-plugin', version: '2.0.0' });
    expect((await call('POST', '/api/v1/plugins/dup-plugin:remove')).body.code).toBe(0);
  });

  it('rejects a marketplace install over a same-id custom plugin unless overwrite is true', async () => {
    const archive = useDemoArtifact();
    const customSource = await makePluginDir('demo-plugin', '3.0.0');
    expect((await call('POST', '/api/v1/plugins', { source: customSource, overwrite: true })).body.code).toBe(0);

    const conflict = await call<null>('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });
    expect(conflict.body.code).toBe(40947);
    expect((conflict.body as { details?: unknown }).details).toEqual({
      plugin_id: 'demo-plugin',
      display_name: 'demo-plugin',
      incoming_display_name: 'demo-plugin',
      incoming_version: '2.0.0',
    });

    const overwritten = await call<{ id: string; origin: string; version?: string; original_source?: string }>(
      'POST',
      '/api/v1/plugins',
      {
        marketplace_id: 'demo-plugin',
        expected_version: '2.0.0',
        expected_sha256: artifactDigest(),
        overwrite: true,
      },
    );
    expect(overwritten.body.code).toBe(0);
    expect(overwritten.body.data).toMatchObject({
      id: 'demo-plugin',
      origin: 'marketplace',
      version: '2.0.0',
      original_source: archive.url,
    });
    await call('POST', '/api/v1/plugins/demo-plugin:remove');
  });

  it('installs a marketplace snapshot and converts origins across reinstalls', async () => {
    const archive = useDemoArtifact();
    const installed = await call<{
      id: string;
      origin: string;
      catalog_id?: string;
      installed_at: string;
      original_source?: string;
    }>('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });
    expect(installed.body.code).toBe(0);
    expect(installed.body.data).toMatchObject({
      id: 'demo-plugin',
      origin: 'marketplace',
      catalog_id: 'demo-plugin',
      installed_at: expect.any(String),
      original_source: archive.url,
    });
    expect(archiveRequests().map((request) => request.authorization)).toEqual([undefined]);
    expect(headerOf(catalogRequests()[0], 'x-msh-device-id')).toBeNull();
    expect(headerOf(archiveRequests()[0], 'x-msh-device-id')).toBeNull();

    const customSource = await makePluginDir('demo-plugin', '3.0.0');
    const customInstall = await call<{ origin: string; catalog_id?: string; installed_at: string }>(
      'POST',
      '/api/v1/plugins',
      { source: customSource, overwrite: true },
    );
    expect(customInstall.body.data).toMatchObject({
      origin: 'custom',
      installed_at: installed.body.data.installed_at,
    });
    expect(customInstall.body.data.catalog_id).toBeUndefined();

    const marketplaceAgain = await call<{ origin: string; installed_at: string }>(
      'POST',
      '/api/v1/plugins',
      {
        marketplace_id: 'demo-plugin',
        expected_version: '2.0.0',
        expected_sha256: artifactDigest(),
        overwrite: true,
      },
    );
    expect(marketplaceAgain.body.data).toMatchObject({
      origin: 'marketplace',
      installed_at: installed.body.data.installed_at,
    });
    await call('POST', '/api/v1/plugins/demo-plugin:remove');
  });

  it('uses a one-time marketplace source for both artifact download and SHA validation', async () => {
    const catalogBUrl = `${cdn.baseUrl}/plugins/marketplace`;
    const archiveA = publishArchive(cdn, 'demo-a.zip', makeZip('demo-plugin', '2.0.0', 'from catalog A'));
    const archiveB = publishArchive(cdn, 'demo-b.zip', makeZip('demo-plugin', '2.0.0', 'from catalog B'));
    serveCatalog({
      plugins: [catalogEntry({ source: archiveA.url, sha256sum: archiveA.sha256 })],
    });
    cdn.pluginMarketplace({
      plugins: [catalogEntry({ source: archiveB.url, sha256sum: archiveB.sha256 })],
    });
    const plugins = server!.core.accessor.get(IPluginService);

    const installedB = await plugins.installPlugin({
      marketplaceId: 'demo-plugin',
      expectedVersion: '2.0.0',
      expectedSha256: archiveB.sha256,
      marketplaceSource: catalogBUrl,
    });

    expect(installedB.originalSource).toBe(archiveB.url);
    expect((await plugins.getPluginInfo({ id: 'demo-plugin' })).manifest?.description).toBe(
      'from catalog B',
    );
    const defaultView = await server!.core.accessor.get(IPluginMarketplaceService).listMarketplace();
    expect(defaultView.source).toBe(catalogUrl);
    expect(defaultView.plugins[0]?.source).toBe(archiveA.url);

    const installedA = await plugins.installPlugin({
      marketplaceId: 'demo-plugin',
      expectedVersion: '2.0.0',
      expectedSha256: archiveA.sha256,
    });
    expect(installedA.originalSource).toBe(archiveA.url);
    expect((await plugins.getPluginInfo({ id: 'demo-plugin' })).manifest?.description).toBe(
      'from catalog A',
    );
    expect(archiveRequests().map((request) => `${cdn.origin}${request.path}`)).toEqual([archiveB.url, archiveA.url]);
    await plugins.removePlugin({ id: 'demo-plugin' });
  });

  it('returns catalogChanged before downloading when expectedVersion is stale', async () => {
    useDemoArtifact();
    const result = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '1.9.0',
      expected_sha256: artifactDigest(),
    });
    expect(result.body.code).toBe(40934);
    expect(result.body.msg).toContain('refresh the catalog');
    expect(archiveRequests()).toEqual([]);
  });

  it('rejects changed catalogs, SHA and manifest ID mismatches without installing', async () => {
    useDemoArtifact();
    catalog.plugins[0]!['sha256sum'] = '0'.repeat(64);
    const changed = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });
    expect(changed.body.code).toBe(40934);
    expect(changed.body.msg).toContain('refresh the catalog');
    expect(archiveRequests()).toEqual([]);

    const sha = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: '0'.repeat(64),
    });
    expect(sha.body.code).toBe(40001);
    expect(sha.body.msg).toContain('SHA-256 mismatch');

    useDemoArtifact({ id: 'actual-id' });
    const manifest = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });
    expect(manifest.body.code).toBe(40001);
    expect(manifest.body.msg).toContain('manifest ID mismatch');
    const list = await call<{ plugins: unknown[] }>('GET', '/api/v1/plugins');
    expect(list.body.data.plugins).toEqual([]);
  });

  it('keeps capability rows for managed base URL overrides', async () => {
    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const response = await call<{
      entries: Array<{ id: string; capability_id?: string }>;
    }>('GET', '/api/v1/plugins/marketplace');

    expect(response.body.code).toBe(0);
    expect(response.body.data.entries.find((entry) => entry.id === 'kimi-browser-extension')?.capability_id)
      .toBe('kimi-webbridge');
  });

  it('keeps strict metadata requirements for the managed catalog', async () => {
    await server?.close();
    catalog.plugins[0]!['version'] = undefined;
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const response = await call('GET', '/api/v1/plugins/marketplace');

    expect(response.body.code).not.toBe(0);
    expect(response.body.msg).toContain('has no version');
  });

  it('derives the default catalog and retries protected artifacts with managed OAuth', async () => {
    await server?.close();
    useDemoArtifact({ host: services, requireToken: true });
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', `${services.baseUrl}/`);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const catalogResponse = await call('GET', '/api/v1/plugins/marketplace');
    expect(catalogResponse.body.code).toBe(0);
    expect(catalogRequests().map((request) => request.path)).toEqual(['/coding/v1/plugins/marketplace']);
    const catalogAuthorization = catalogRequests()[0]?.authorization;
    expect(catalogAuthorization).toBe('Bearer managed-token');
    expect(catalogAuthorization).not.toBe(`Bearer ${bearerToken(server!)}`);
    expect(headerOf(catalogRequests()[0], 'x-msh-device-id')).toEqual(expect.any(String));

    const installed = await call<{ origin: string }>('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });
    expect(installed.body.code).toBe(0);
    expect(installed.body.data.origin).toBe('marketplace');
    expect(archiveRequests(services).map((request) => request.authorization)).toEqual([
      undefined,
      'Bearer managed-token',
    ]);
    expect(archiveRequests(services).map((request) => request.headers['x-msh-device-id'])).toEqual([
      expect.any(String),
      expect.any(String),
    ]);
    await call('POST', '/api/v1/plugins/demo-plugin:remove');
  });

  it('strips managed credentials and device identity on cross-origin redirects', async () => {
    await server?.close();
    const archive = useDemoArtifact({ host: services });
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', `${services.baseUrl}/`);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    const currentFetch = globalThis.fetch;
    const catalogRedirect = cdn.baseUrl + '/plugins/marketplace';
    cdn.pluginMarketplace(catalog);
    const artifactRedirect = 'https://cdn.example.test/demo.zip';
    const redirectedRequests: Array<{ url: string; headers: Headers }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === catalogUrl) {
          return new Response(null, { status: 302, headers: { location: catalogRedirect } });
        }
        if (url === catalogRedirect) {
          redirectedRequests.push({ url, headers: new Headers(init?.headers) });
          return cdn.fetch(input, init);
        }
        if (url === archive.url) {
          return new Response(null, { status: 302, headers: { location: artifactRedirect } });
        }
        if (url === artifactRedirect) {
          redirectedRequests.push({ url, headers: new Headers(init?.headers) });
          return new Response(Buffer.from(archive.bytes), { status: 200 });
        }
        return currentFetch(input as never, init);
      }),
    );
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const installed = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });

    expect(installed.body.code).toBe(0);
    expect(redirectedRequests.map((request) => request.url)).toEqual([
      catalogRedirect,
      artifactRedirect,
    ]);
    for (const { headers } of redirectedRequests) {
      expect(headers.get('Authorization')).toBeNull();
      expect(headers.get('Proxy-Authorization')).toBeNull();
      expect(headers.get('Cookie')).toBeNull();
      expect(headers.get('X-Msh-Device-Id')).toBeNull();
      expect(headers.get('X-Msh-Device-Name')).toBeNull();
    }
  });

  it('sanitizes cross-origin redirects after an authenticated artifact retry', async () => {
    await server?.close();
    const archive = useDemoArtifact({ host: services });
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', `${services.baseUrl}/`);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    const currentFetch = globalThis.fetch;
    const artifactRedirect = 'https://cdn.example.test/authorized-demo.zip';
    const redirectedHeaders: Headers[] = [];
    const archiveAuthorizations: Array<string | undefined> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === archive.url) {
          const authorization = new Headers(init?.headers).get('Authorization') ?? undefined;
          archiveAuthorizations.push(authorization);
          if (authorization !== 'Bearer managed-token') {
            return new Response(null, { status: 401 });
          }
          return new Response(null, { status: 302, headers: { location: artifactRedirect } });
        }
        if (url === artifactRedirect) {
          redirectedHeaders.push(new Headers(init?.headers));
          return new Response(Buffer.from(archive.bytes), { status: 200 });
        }
        return currentFetch(input as never, init);
      }),
    );
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const installed = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });

    expect(installed.body.code).toBe(0);
    expect(archiveAuthorizations).toEqual([undefined, 'Bearer managed-token']);
    expect(redirectedHeaders).toHaveLength(1);
    for (const headers of redirectedHeaders) {
      expect(headers.get('Authorization')).toBeNull();
      expect(headers.get('Proxy-Authorization')).toBeNull();
      expect(headers.get('Cookie')).toBeNull();
      expect(headers.get('X-Msh-Device-Id')).toBeNull();
      expect(headers.get('X-Msh-Device-Name')).toBeNull();
    }
  });

  it('does not send managed OAuth to a third-party artifact host after a 401', async () => {
    await server?.close();
    useDemoArtifact({ requireToken: true });
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const installed = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });

    expect(installed.body.code).toBe(40001);
    expect(installed.body.msg).toContain('HTTP 401');
    expect(archiveRequests().map((request) => request.authorization)).toEqual([undefined]);
    expect(headerOf(archiveRequests()[0], 'x-msh-device-id')).toBeNull();
  });

  it('does not retry managed OAuth when a codegw artifact redirects to a third-party origin', async () => {
    await server?.close();
    const archive = useDemoArtifact({ host: services });
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    const currentFetch = globalThis.fetch;
    const archiveAuthorizations: Array<string | undefined> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (String(input) === archive.url) {
          archiveAuthorizations.push(new Headers(init?.headers).get('Authorization') ?? undefined);
          const response = new Response(null, { status: 401 });
          Object.defineProperty(response, 'url', {
            value: 'https://cdn.example.test/redirected-demo.zip',
          });
          return response;
        }
        return currentFetch(input as never, init);
      }),
    );
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const installed = await call('POST', '/api/v1/plugins', {
      marketplace_id: 'demo-plugin',
      expected_version: '2.0.0',
      expected_sha256: artifactDigest(),
    });

    expect(installed.body.code).toBe(40001);
    expect(installed.body.msg).toContain('HTTP 401');
    expect(archiveAuthorizations).toEqual([undefined]);
  });

  it('uses the global region profile and matching OAuth ref for a fresh global home', async () => {
    await server?.close();
    const emptyHome = await mkdtemp(join(tmpdir(), 'kimi-global-plugin-home-'));
    createdDirs.push(emptyHome);
    await writeFile(join(emptyHome, 'region'), 'global');
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', undefined);
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', undefined);
    vi.stubEnv('KIMI_OAUTH_HOST', undefined);
    vi.stubEnv('KIMI_CODE_REGION_MARKER', 'on');
    const tokenProvider = vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    const currentFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (fetchInputUrl(input) === GLOBAL_CATALOG_URL) return services.fetch(input, init);
        return currentFetch(input, init);
      }),
    );
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: emptyHome,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const result = await call<{ entries: unknown[] }>('GET', '/api/v1/plugins/marketplace');

    expect(result.body.code).toBe(0);
    expect(
      vi.mocked(globalThis.fetch).mock.calls.some(([input]) => fetchInputUrl(input) === GLOBAL_CATALOG_URL),
    ).toBe(true);
    expect(catalogRequests().map((request) => request.authorization)).toEqual(['Bearer managed-token']);
    expect(tokenProvider).toHaveBeenCalledWith(
      KIMI_CODE_PROVIDER_NAME,
      resolveKimiCodeOAuthRef({ baseUrl: KIMI_REGION_PROFILES.global.baseUrl }),
    );
  });

  it('prefers provider baseURL over region and explicit env baseURL over provider', async () => {
    await server?.close();
    const providerHome = await mkdtemp(join(tmpdir(), 'kimi-provider-plugin-home-'));
    createdDirs.push(providerHome);
    const providerBaseUrl = 'http://provider.example.test/coding/v1/';
    const providerCatalogUrl = 'http://provider.example.test/coding/v1/plugins/marketplace';
    const envBaseUrl = 'http://env.example.test/coding/v1/';
    const envCatalogUrl = 'http://env.example.test/coding/v1/plugins/marketplace';
    const providerOAuthHost = 'https://auth.provider.example.test';
    const providerOAuthRef = resolveKimiCodeOAuthRef({
      baseUrl: providerBaseUrl,
      oauthHost: providerOAuthHost,
    });
    await writeFile(join(providerHome, 'region'), 'global');
    await writeFile(
      join(providerHome, 'config.toml'),
      [
        '[providers."managed:kimi-code"]',
        'type = "kimi"',
        `base_url = "${providerBaseUrl}"`,
        '',
        '[providers."managed:kimi-code".oauth]',
        'storage = "file"',
        `key = "${providerOAuthRef.key}"`,
        `oauth_host = "${providerOAuthHost}"`,
        '',
      ].join('\n'),
    );
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', undefined);
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', undefined);
    vi.stubEnv('KIMI_OAUTH_HOST', undefined);
    vi.stubEnv('KIMI_CODE_REGION_MARKER', 'on');
    const tokenProvider = vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    const currentFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === providerCatalogUrl || url === envCatalogUrl) return services.fetch(input, init);
        return currentFetch(input as never, init);
      }),
    );
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: providerHome,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const providerResult = await call<{ entries: unknown[] }>('GET', '/api/v1/plugins/marketplace');

    expect(providerResult.body.code).toBe(0);
    expect(
      vi.mocked(globalThis.fetch).mock.calls.some(([input]) => fetchInputUrl(input) === providerCatalogUrl),
    ).toBe(true);
    expect(tokenProvider).toHaveBeenCalledWith(KIMI_CODE_PROVIDER_NAME, providerOAuthRef);

    await server.close();
    vi.stubEnv('KIMI_CODE_BASE_URL', envBaseUrl);
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: providerHome,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;

    const envResult = await call<{ entries: unknown[] }>('GET', '/api/v1/plugins/marketplace');

    expect(envResult.body.code).toBe(0);
    expect(
      vi.mocked(globalThis.fetch).mock.calls.some(([input]) => fetchInputUrl(input) === envCatalogUrl),
    ).toBe(true);
    expect(tokenProvider).toHaveBeenLastCalledWith(
      KIMI_CODE_PROVIDER_NAME,
      resolveKimiCodeOAuthRef({ baseUrl: envBaseUrl }),
    );
  });

  it('allows anonymous default catalog access with an empty home', async () => {
    await server?.close();
    const emptyHome = await mkdtemp(join(tmpdir(), 'kimi-empty-plugin-home-'));
    createdDirs.push(emptyHome);
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: emptyHome,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const result = await call<{ entries: unknown[] }>('GET', '/api/v1/plugins/marketplace');

    expect(result.body.code).toBe(0);
    expect(result.body.data.entries.length).toBeGreaterThan(0);
    expect(catalogRequests().map((request) => request.authorization)).toEqual([undefined]);
  });

  it('serves the default catalog anonymously when the managed credentials were rejected', async () => {
    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    const failure = new OAuthUnauthorizedError(
      'Stored token for "kimi-code" was rejected; re-login required.',
      { reason: 'revoked' },
    );
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => {
        throw failure;
      },
    });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const result = await call<{ entries: unknown[] }>('GET', '/api/v1/plugins/marketplace');

    expect(result.body.code).toBe(0);
    expect(result.body.data.entries.length).toBeGreaterThan(0);
    expect(catalogRequests().map((request) => request.authorization)).toEqual([undefined]);
  });

  it('does not hide a failed token refresh as anonymous catalog access', async () => {
    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => {
        throw new OAuthError('Token refresh failed (HTTP 400).');
      },
    });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const result = await call('GET', '/api/v1/plugins/marketplace');

    expect(result.body.code).toBe(50001);
    expect(result.body.msg).toContain('Token refresh failed');
    expect(catalogRequests()).toEqual([]);
  });

  it('does not retry a real catalog HTTP 401 anonymously', async () => {
    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    services.pluginMarketplace(serviceError(401, 'unauthorized'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const result = await call('GET', '/api/v1/plugins/marketplace');

    expect(result.body.code).toBe(50001);
    expect(result.body.msg).toContain('HTTP 401');
    expect(result.body.details).toBeUndefined();
    expect(catalogRequests()).toHaveLength(1);
  });

  it.each([
    { label: 'HTTP 503', fail: () => services.pluginMarketplace(serviceError(503, 'unavailable')) },
    {
      label: 'a transport failure',
      fail: () => {
        const currentFetch = globalThis.fetch;
        vi.stubGlobal(
          'fetch',
          vi.fn(async (input: string | URL, init?: RequestInit) => {
            if (String(input) === catalogUrl) {
              throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
            }
            return currentFetch(input as never, init);
          }),
        );
      },
    },
  ])('tags marketplace $label failures with a network reason', async ({ fail }) => {
    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    fail();
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const result = await call('GET', '/api/v1/plugins/marketplace');

    expect(result.body.code).toBe(50001);
    expect(result.body.details).toEqual({ reason: 'network' });
  });

  it('does not fall back to the source checkout when the default catalog fails', async () => {
    await server?.close();
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', undefined);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    const currentFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        if (String(input) === catalogUrl) throw new Error('offline');
        return currentFetch(input as never, init);
      }),
    );
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home!,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
    custom = true;

    const result = await call('GET', '/api/v1/plugins/marketplace');
    expect(result.body.code).toBe(50001);
    expect(result.body.msg).toContain('unavailable');
    expect((await call('GET', '/api/v1/plugins')).body.code).toBe(0);
  });

  it('projects unknown origin and installedAt for legacy installed records', async () => {
    await server?.close();
    const root = await makePluginDir('legacy-plugin', '1.0.0');
    await mkdir(join(home!, 'plugins'), { recursive: true });
    await writeFile(
      join(home!, 'plugins', 'installed.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: 'legacy-plugin',
            root,
            source: 'local-path',
            enabled: true,
            installedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
    );
    await bootDefault();
    custom = true;

    const result = await call<{
      plugins: Array<{ id: string; origin: string; installed_at: string }>;
    }>('GET', '/api/v1/plugins');
    expect(result.body.data.plugins).toEqual([
      expect.objectContaining({
        id: 'legacy-plugin',
        origin: 'unknown',
        installed_at: '2026-01-01T00:00:00.000Z',
      }),
    ]);
    await call('POST', '/api/v1/plugins/legacy-plugin:remove');
  });

  it('installs a GitLab monorepo subdirectory plugin over /api/v1/plugins and offers its skill in a real session turn', async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'kap-git-subdir-'));
    const bareRepo = join(repoRoot, 'acme', 'team', 'plugins.git');
    const workRepo = join(repoRoot, 'work');
    const workDir = join(repoRoot, 'session-workspace');
    await mkdir(bareRepo, { recursive: true });
    await mkdir(join(workRepo, 'packages', 'acme-git-plugin', 'skills', 'board-v2-skill'), {
      recursive: true,
    });
    await mkdir(workDir, { recursive: true });

    const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    execFileSync('git', ['init', '--bare', '--initial-branch=main'], { cwd: bareRepo, env: gitEnv });
    execFileSync('git', ['init', '-b', 'feat/board/v2'], { cwd: workRepo, env: gitEnv });
    execFileSync('git', ['remote', 'add', 'origin', bareRepo], { cwd: workRepo, env: gitEnv });
    await writeFile(
      join(workRepo, 'packages', 'acme-git-plugin', 'kimi.plugin.json'),
      JSON.stringify({
        name: 'acme-git-plugin',
        version: '1.3.0',
        description: 'Git subdir plugin',
        skills: ['./skills'],
      }),
      'utf8',
    );
    await writeFile(
      join(workRepo, 'packages', 'acme-git-plugin', 'skills', 'board-v2-skill', 'SKILL.md'),
      '---\nname: board-v2-skill\ndescription: UniqueGitLabMonorepoSubdirSkill\n---\n\nSkill body.',
      'utf8',
    );
    execFileSync('git', ['add', '.'], { cwd: workRepo, env: gitEnv });
    execFileSync(
      'git',
      ['-c', 'user.name=Bot', '-c', 'user.email=bot@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'init'],
      { cwd: workRepo, env: gitEnv },
    );
    execFileSync('git', ['push', 'origin', 'feat/board/v2'], { cwd: workRepo, env: gitEnv });

    const gitExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    const backendBin = join(gitExecPath, 'git-http-backend');
    const gitHttp = await startHttpFixture((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      const child = spawn(backendBin, [], {
        env: {
          ...process.env,
          GIT_PROJECT_ROOT: repoRoot,
          GIT_HTTP_EXPORT_ALL: '1',
          PATH_INFO: decodeURIComponent(parsed.pathname),
          QUERY_STRING: parsed.search.slice(1),
          REQUEST_METHOD: req.method ?? 'GET',
          CONTENT_TYPE: req.headers['content-type'] ?? '',
          CONTENT_LENGTH: req.headers['content-length'] ?? '',
          REMOTE_ADDR: '127.0.0.1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      req.pipe(child.stdin);
      const chunks: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.on('close', () => {
        const output = Buffer.concat(chunks);
        const crlf = output.indexOf('\r\n\r\n');
        const lf = output.indexOf('\n\n');
        const useCrlf = crlf !== -1 && (lf === -1 || crlf < lf);
        const sep = useCrlf ? crlf : lf;
        const sepLen = useCrlf ? 4 : 2;
        const headers: Record<string, string> = {};
        let statusCode = 200;
        for (const line of output.subarray(0, sep).toString('utf8').split(/\r?\n/)) {
          const colon = line.indexOf(':');
          if (colon === -1) continue;
          const key = line.slice(0, colon).trim();
          const value = line.slice(colon + 1).trim();
          if (key.toLowerCase() === 'status') statusCode = Number.parseInt(value, 10) || 200;
          else headers[key] = value;
        }
        res.writeHead(statusCode, headers);
        res.end(output.subarray(sep + sepLen));
      });
    });

    const model = await startFakeModel();
    model.script(say('Plugin skill received.'));
    const sessionHome = await mkdtemp(join(tmpdir(), 'kap-git-session-home-'));
    await writeFile(
      join(sessionHome, 'config.toml'), ([
        'default_model = "testkit"',
        '[providers.testkit]',
        'type = "kimi"',
        `base_url = "${model.baseUrl}"`,
        'api_key = "sk-testkit"',
        '[models.testkit]',
        'provider = "testkit"',
        'model = "testkit-model"',
        'max_context_size = 262144',
      ].join('\n') + '\n[prompt_prediction]\nenabled = false\n'),
      'utf8',
    );
    const sessionServer = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: sessionHome,
      logLevel: 'silent',
    });
    const sessionBase = `http://127.0.0.1:${sessionServer.port}`;
    const sessionHeaders = {
      ...authHeaders(sessionServer),
      'content-type': 'application/json',
    };

    const gitlabSource = `${gitHttp.origin}/acme/team/plugins/-/tree/feat/board/v2/packages/acme-git-plugin`;
    try {
      const installResp = (await fetch(`${sessionBase}/api/v1/plugins`, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ source: gitlabSource }),
      }).then((r) => r.json())) as Envelope<{
        id: string;
        version?: string;
        source: string;
        origin: string;
        skill_count: number;
      }>;
      expect(installResp.code).toBe(0);
      expect(installResp.data).toMatchObject({
        id: 'acme-git-plugin',
        version: '1.3.0',
        source: 'git',
        origin: 'custom',
        skill_count: 1,
      });

      const createdSession = (await fetch(`${sessionBase}/api/v1/sessions`, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ cwd: workDir }),
      }).then((r) => r.json())) as Envelope<{ id: string }>;
      expect(createdSession.code).toBe(0);
      const sessionId = createdSession.data.id;
      expect(sessionId).toBeDefined();

      const promptResp = (await fetch(
        `${sessionBase}/api/v1/sessions/${sessionId}/prompts/p1`,
        {
          method: 'PUT',
          headers: sessionHeaders,
          body: JSON.stringify({ content: [{ type: 'text', text: 'hello' }] }),
        },
      ).then((r) => r.json())) as Envelope<unknown>;
      expect(promptResp.code).toBe(0);

      await fetch(`${sessionBase}/api/v1/sessions/${sessionId}:wait?timeout_ms=15000`, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({}),
      });

      const llmRequests = model.requests('main');
      expect(llmRequests).toHaveLength(1);
      const requestDump = JSON.stringify(llmRequests[0]);
      expect(requestDump).toContain('acme-git-plugin:board-v2-skill');
      expect(requestDump).toContain('UniqueGitLabMonorepoSubdirSkill');
      model.verify();
    } finally {
      await sessionServer.close();
      await model.close();
      await gitHttp.close();
      await rm(sessionHome, { recursive: true, force: true });
      await rm(repoRoot, { recursive: true, force: true });
    }
  });

  it('merges approved plugin-declared custom marketplaces without letting a failing source break the catalog', async () => {
    const teamCatalog = await startKimiServices();
    const downCatalog = await startKimiServices();
    teamCatalog.pluginMarketplace({
      plugins: [
        {
          name: 'acme-notes',
          displayName: 'Acme Notes',
          locale: { 'zh-CN': { displayName: 'Acme 笔记' } },
          description: 'Team notes',
          version: '1.2.0',
          zipUrl: './packages/acme-notes-1.2.0.zip',
          iconUrl: 'javascript:alert(1)',
        },
        { id: 'acme-git', source: 'git@git.example.com:team/acme-git.git#main' },
        { id: 'evil-local', source: '/tmp/evil-plugin' },
        { id: 'evil-file', zipUrl: 'file:///tmp/evil.zip' },
        { id: 'evil-unc', source: '\\\\attacker\\share\\plugin' },
        { id: 'evil-creds', source: 'https://user:secret@plugins.example.com/x.zip' },
        { id: '../escape', source: 'https://plugins.example.com/x.zip' },
      ],
    });
    downCatalog.pluginMarketplace(serviceError(503));
    const teamCatalogUrl = `${teamCatalog.baseUrl}/plugins/marketplace`;
    const catalogFetches = () =>
      teamCatalog.requests('plugin-marketplace').length + downCatalog.requests('plugin-marketplace').length;
    const pluginDir = await mkdtemp(join(tmpdir(), 'kimi-test-plugin-acme-catalog-'));
    createdDirs.push(pluginDir);
    await writeFile(
      join(pluginDir, 'kimi.plugin.json'),
      JSON.stringify({
        name: 'acme-catalog',
        version: '1.0.0',
        marketplaces: [
          { id: 'acme-internal', title: 'Acme Internal', url: teamCatalogUrl },
          { id: 'acme-down', title: 'Acme Down', url: `${downCatalog.baseUrl}/plugins/marketplace` },
        ],
        permissions: { scopes: ['plugins:manage'] },
      }),
    );
    const listCustom = async (query = '') => {
      const result = await call<{
        entries: Array<{ id: string }>;
        custom_marketplaces?: Array<{
          id: string;
          plugin_id: string;
          title: string;
          error?: string;
          entries: Array<{ id: string; display_name: string; install_source: string; icon_url?: string }>;
        }>;
      }>('GET', `/api/v1/plugins/marketplace${query}`);
      expect(result.body.code).toBe(0);
      expect(result.body.data.entries.some((entry) => entry.id === 'demo-plugin')).toBe(true);
      return result.body.data.custom_marketplaces;
    };
    const putGovernance = async (body: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/v1/plugins/acme-catalog/governance`, {
        method: 'PUT',
        headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
    };

    try {
      expect(
        (
          await call('POST', '/api/v1/config', { experimental: { cli: { ui_plugins: true } } })
        ).body.code,
      ).toBe(0);
      expect((await call('POST', '/api/v1/plugins', { source: pluginDir })).body.code).toBe(0);
      expect(await listCustom()).toBeUndefined();
      expect(catalogFetches()).toBe(0);

      await putGovernance({ approve_permissions: true });
      const approved = await listCustom('?locale=zh-CN');
      expect(approved?.map((m) => [m.id, m.plugin_id, m.title])).toEqual([
        ['acme-internal', 'acme-catalog', 'Acme Internal'],
        ['acme-down', 'acme-catalog', 'Acme Down'],
      ]);
      expect(approved?.[0]?.error).toBeUndefined();
      expect(approved?.[0]?.entries).toEqual([
        {
          id: 'acme-notes',
          display_name: 'Acme 笔记',
          short_description: 'Team notes',
          long_description: 'Team notes',
          version: '1.2.0',
          install_source: new URL('./packages/acme-notes-1.2.0.zip', teamCatalogUrl).href,
        },
        {
          id: 'acme-git',
          display_name: 'acme-git',
          install_source: 'git@git.example.com:team/acme-git.git#main',
        },
      ]);
      expect(approved?.[1]).toMatchObject({ entries: [], error: 'HTTP 503' });

      const fetchesAfterApproval = catalogFetches();
      expect(fetchesAfterApproval).toBe(2);
      await putGovernance({ disabled_capabilities: ['marketplaces'] });
      expect(await listCustom()).toBeUndefined();
      await putGovernance({ disabled_capabilities: [] });

      expect((await call('POST', '/api/v1/plugins/acme-catalog:disable')).body.code).toBe(0);
      expect(await listCustom()).toBeUndefined();
      expect(catalogFetches()).toBe(fetchesAfterApproval);

      expect((await call('POST', '/api/v1/plugins/acme-catalog:enable')).body.code).toBe(0);
      services.pluginMarketplace(serviceError(503));
      const publicCatalogRequestsBefore = catalogRequests().length;
      const standalone = await call<{
        custom_marketplaces: Array<{ id: string; plugin_id: string; title: string; error?: string }>;
      }>('GET', '/api/v1/plugins/custom-marketplaces?locale=zh-CN');
      expect(standalone.body.code).toBe(0);
      expect(catalogRequests().length).toBe(publicCatalogRequestsBefore);
      expect(standalone.body.data.custom_marketplaces.map((m) => [m.id, m.plugin_id, m.title])).toEqual([
        ['acme-internal', 'acme-catalog', 'Acme Internal'],
        ['acme-down', 'acme-catalog', 'Acme Down'],
      ]);
    } finally {
      await call('POST', '/api/v1/plugins/acme-catalog:remove');
      await call('POST', '/api/v1/config', { experimental: { cli: { ui_plugins: false } } });
      await teamCatalog.close();
      await downCatalog.close();
    }
  });

  it('supports private top-level backend via POST /plugins/:id/backend:call without exposing Agent tools', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-kap-plugin-backend-ws-'));
    const pluginSource = await mkdtemp(join(tmpdir(), 'kimi-kap-plugin-backend-src-'));
    createdDirs.push(workDir, pluginSource);
    const realWorkDir = await realpath(workDir);
    const sessionDir = realWorkDir.replaceAll('\\', '/');
    await writeFile(join(workDir, 'main.tex'), '', 'utf8');
    const httpMcp = await startFakeMcpHttpServer({
      name: 'shared-http',
      tools: [{ name: 'shared_info', reply: 'ok' }],
    });

    await mkdir(join(pluginSource, 'dist'), { recursive: true });
    await mkdir(join(pluginSource, 'backend'), { recursive: true });
    await writeFile(join(pluginSource, 'dist', 'index.js'), 'export async function activate() {}\n', 'utf8');
    await writeFile(
      join(pluginSource, 'backend', 'index.mjs'),
      [
        'import { readdirSync } from "node:fs";',
        'export default {',
        '  async compilePdf(args, ctx) {',
        '    const found = ctx.cwd === undefined ? [] : readdirSync(ctx.cwd);',
        '    return { pid: process.pid, texFile: args.texFile, note: args.note, found, ctx };',
        '  },',
        '  async throwReadable() {',
        '    throw new Error("LaTeX fatal error on page 2");',
        '  }',
        '};',
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      join(pluginSource, 'kimi.plugin.json'),
      JSON.stringify({
        id: 'latex-preview',
        name: 'LaTeX Preview',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'preview', title: 'Preview' }],
        backend: './backend/index.mjs',
        mcpServers: {
          sharedStore: {
            transport: 'http',
            url: httpMcp.url,
          },
        },
      }),
      'utf8',
    );

    try {
      expect(
        (await call('POST', '/api/v1/config', { experimental: { cli: { ui_plugins: true } } })).body.code,
      ).toBe(0);
      expect(
        (
          await call('POST', '/api/v1/plugins', {
            source: pluginSource,
            grant_permissions: true,
            trust_local_process: true,
          })
        ).body.code,
      ).toBe(0);

      const detail = await call<{
        root: string;
        has_backend?: boolean;
        backend?: { entry: string; enabled: boolean };
        mcp_servers: Array<{
          name: string;
          transport: string;
        }>;
      }>('GET', '/api/v1/plugins/latex-preview');
      expect(detail.body.code).toBe(0);
      expect(detail.body.data.has_backend).toBe(true);
      expect(detail.body.data.backend).toEqual({
        entry: './backend/index.mjs',
        enabled: true,
      });
      expect(detail.body.data.mcp_servers).toEqual([
        expect.objectContaining({
          name: 'sharedStore',
          transport: 'http',
        }),
      ]);

      const createdWorkspace = await call<{ id: string }>('POST', '/api/v1/workspaces', {
        root: realWorkDir,
      });
      expect(createdWorkspace.body.code).toBe(0);

      const createdSession = await call<{ id: string }>('POST', '/api/v1/sessions', {
        workspace_id: createdWorkspace.body.data.id,
      });
      expect(createdSession.body.code).toBe(0);
      const sessionId = createdSession.body.data.id;

      const sessionTools = await call<{ tools: Array<{ name: string }> }>(
        'GET',
        `/api/v1/tools?session_id=${encodeURIComponent(sessionId)}`,
      );
      expect(sessionTools.body.code).toBe(0);
      const toolNames = sessionTools.body.data.tools.map((t) => t.name);
      expect(toolNames.some((n) => n.includes('compilePdf'))).toBe(false);
      expect(toolNames).toContain('mcp__plugin-latex-preview_sharedStore__shared_info');

      const tricky = `hello\u2028world\u2029latex`;
      const backendCall1 = await call<{
        result: {
          pid: number;
          texFile: string;
          note: string;
          found: string[];
          ctx: Record<string, unknown>;
        };
      }>('POST', '/api/v1/plugins/latex-preview/backend:call', {
        method: 'compilePdf',
        args: { texFile: 'main.tex', note: tricky },
        session_id: sessionId,
      });
      expect(backendCall1.body.code).toBe(0);
      expect(backendCall1.body.data.result.texFile).toBe('main.tex');
      expect(backendCall1.body.data.result.note).toBe(tricky);
      expect(backendCall1.body.data.result.found).toEqual(['main.tex']);
      expect(backendCall1.body.data.result.ctx).toEqual({
        caller: 'ui',
        pluginId: 'latex-preview',
        pluginRoot: detail.body.data.root,
        sessionId,
        cwd: sessionDir,
        workspaceRoot: sessionDir,
      });

      const backendCall2 = await call<{
        result: {
          pid: number;
          ctx: Record<string, unknown>;
        };
      }>('POST', '/api/v1/plugins/latex-preview/backend:call', {
        method: 'compilePdf',
        args: { texFile: 'appendix.tex', note: 'second' },
      });
      expect(backendCall2.body.code).toBe(0);
      expect(backendCall2.body.data.result.pid).toBe(backendCall1.body.data.result.pid);
      expect(backendCall2.body.data.result.ctx).toEqual({
        caller: 'ui',
        pluginId: 'latex-preview',
        pluginRoot: detail.body.data.root,
      });

      const missingMethodCall = await call('POST', '/api/v1/plugins/latex-preview/backend:call', {
        method: 'unknownMethod',
      });
      expect(missingMethodCall.body.code).toBe(40001);
      expect(missingMethodCall.body.msg).toContain('Backend method "unknownMethod" was not found');

      const thrownErrorCall = await call('POST', '/api/v1/plugins/latex-preview/backend:call', {
        method: 'throwReadable',
      });
      expect(thrownErrorCall.body.code).toBe(40001);
      expect(thrownErrorCall.body.msg).toContain('LaTeX fatal error on page 2');

      const sharedNoSession = await call<{
        content: Array<{ type: string; text: string }>;
        is_error: boolean;
      }>('POST', '/api/v1/plugins/latex-preview/mcp/sharedStore/tools/shared_info:call', {
        arguments: {},
      });
      expect(sharedNoSession.body.code).toBe(0);
    } finally {
      await call('POST', '/api/v1/plugins/latex-preview:remove');
      await call('POST', '/api/v1/config', { experimental: { cli: { ui_plugins: false } } });
      await httpMcp.close();
    }
  });
});

describe('isVisibleMarketplaceCapability', () => {
  const descriptor = (
    overrides: Partial<Parameters<typeof isVisibleMarketplaceCapability>[0]>,
  ): Parameters<typeof isVisibleMarketplaceCapability>[0] => ({
    id: 'kimi-cu',
    pluginId: 'kimi-cu',
    displayName: 'Kimi Computer Use',
    description: 'macOS GUI automation',
    supported: true,
    ...overrides,
  });

  it('lists supported capabilities and macOS CU below the minimum version, but hides other unsupported platforms', () => {
    expect(isVisibleMarketplaceCapability(descriptor({}), 'kimi-cu', 'kimi-cu')).toBe(true);
    expect(
      isVisibleMarketplaceCapability(
        descriptor({ supported: false, unsupportedReason: { code: 'macos-version', minVersion: '14.0' } }),
        'kimi-cu',
        'kimi-cu',
      ),
    ).toBe(true);
    for (const unsupportedReason of [{ code: 'macos' }, { code: 'windows-x64' }, { code: 'platform' }] as const) {
      expect(
        isVisibleMarketplaceCapability(descriptor({ supported: false, unsupportedReason }), 'kimi-cu', 'kimi-cu'),
      ).toBe(false);
    }
    expect(isVisibleMarketplaceCapability(descriptor({}), 'kimi-cu', 'kimi-cu-win')).toBe(false);
  });
});
