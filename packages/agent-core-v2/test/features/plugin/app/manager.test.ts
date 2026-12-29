import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { createKimiServices, createAssetDownload, createGitHubSource, startKimiServices } from '@moonshot-ai/testkit/services';
import { zipDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PluginManager } from '#/features/plugin/app/manager';
import { discoverFileSkills } from '#/features/skill/catalog/fileSkillDiscovery';

const inUseFolders = vi.hoisted(() => new Set<string>());

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (inUseFolders.has(from)) {
        throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}' -> '${to}'`), {
          code: 'EBUSY',
        });
      }
      await actual.rename(from, to);
    },
  };
});

describe('PluginManager', () => {
  let home: string;
  let root: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'plugin-manager-home-'));
    root = await mkdtemp(join(tmpdir(), 'plugin-manager-root-'));
    await mkdir(join(home, 'plugins'), { recursive: true });
    await mkdir(join(root, 'commands'), { recursive: true });
    await writeFile(join(root, 'commands', 'deploy.md'), '---\ndescription: Deploy\n---\n\nBody', 'utf8');
    await writeFile(
      join(root, 'kimi.plugin.json'),
      JSON.stringify({
        name: 'demo',
        commands: ['./commands'],
        hooks: [{ event: 'Stop', command: 'echo stop' }],
      }),
      'utf8',
    );
    await writeFile(
      join(home, 'plugins', 'installed.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: 'demo',
            root,
            source: 'local-path',
            enabled: true,
            installedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      'utf8',
    );
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });

  async function makeZip(
    id: string,
    version = '1.0.0',
    skillName?: string,
    customize?: (sourceRoot: string) => Promise<void>,
  ): Promise<{ dir: string; buffer: Buffer }> {
    const dir = await mkdtemp(join(tmpdir(), 'plugin-zip-fixture-'));
    const sourceRoot = join(dir, 'source');
    await mkdir(sourceRoot);
    await writeFile(
      join(sourceRoot, 'kimi.plugin.json'),
      JSON.stringify({
        name: id,
        version,
        skills: skillName === undefined ? undefined : ['./skills'],
      }),
      'utf8',
    );
    if (skillName !== undefined) {
      const skillDir = join(sourceRoot, 'skills', skillName);
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, 'SKILL.md'),
        `---\nname: ${skillName}\ndescription: Test skill\n---\n\nBody`,
        'utf8',
      );
    }
    await customize?.(sourceRoot);
    return { dir, buffer: Buffer.from(await zipDirectory(sourceRoot)) };
  }

  async function makeLegacyWebbridge(): Promise<string> {
    const legacyRoot = await mkdtemp(join(tmpdir(), 'plugin-legacy-webbridge-'));
    await writeFile(
      join(legacyRoot, 'kimi.plugin.json'),
      JSON.stringify({ name: 'kimi-webbridge', version: '1.0.0' }),
      'utf8',
    );
    await writeFile(
      join(home, 'plugins', 'installed.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: 'kimi-webbridge',
            root: legacyRoot,
            source: 'zip-url',
            origin: 'marketplace',
            catalogId: 'kimi-webbridge',
            enabled: false,
            installedAt: '2020-01-01T00:00:00.000Z',
            capabilities: { mcpServers: { mac: { enabled: false } } },
          },
        ],
      }),
      'utf8',
    );
    return legacyRoot;
  }

  function installWebbridge(
    manager: PluginManager,
    fixture: { readonly buffer: Buffer },
  ): ReturnType<PluginManager['installAndReload']> {
    return manager.installAndReload('https://example.test/kimi-browser-extension.zip', {
      expectedSha256: createHash('sha256').update(fixture.buffer).digest('hex'),
      expectedPluginId: 'kimi-browser-extension',
      origin: 'marketplace',
      catalogId: 'kimi-browser-extension',
      migrateFrom: 'kimi-webbridge',
      requiredSkill: 'kimi-webbridge',
      fetchImpl: createAssetDownload(fixture.buffer).fetch,
    });
  }

  it('loads installed plugins and exposes summaries, hooks, and commands', async () => {
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();

    expect(manager.summaries()).toEqual([
      expect.objectContaining({
        id: 'demo',
        state: 'ok',
        origin: 'unknown',
        installedAt: '2026-01-01T00:00:00.000Z',
        commandCount: 1,
        hookCount: 1,
      }),
    ]);
    expect(manager.enabledHooks()).toEqual([
      {
        event: 'Stop',
        command: 'echo stop',
        cwd: root,
        env: { KIMI_CODE_HOME: home, KIMI_PLUGIN_ROOT: root },
      },
    ]);
    await expect(manager.enabledCommands()).resolves.toEqual([
      expect.objectContaining({ pluginId: 'demo', name: 'deploy', description: 'Deploy' }),
    ]);
  });

  it('includes declared hook details in installed info and inspect capabilities', async () => {
    await writeFile(
      join(root, 'kimi.plugin.json'),
      JSON.stringify({
        name: 'demo',
        commands: ['./commands'],
        hooks: [
          { event: 'PreToolUse', matcher: 'Bash', command: 'node ./hooks/check.mjs', timeout: 5 },
          { event: 'Stop', command: 'echo stop' },
        ],
      }),
      'utf8',
    );
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();

    expect(manager.info('demo')?.hooks).toEqual([
      { event: 'PreToolUse', matcher: 'Bash', command: 'node ./hooks/check.mjs', timeout: 5 },
      { event: 'Stop', command: 'echo stop' },
    ]);
    await expect(manager.inspect(root, {})).resolves.toMatchObject({
      target: { hookCount: 2 },
      hooks: [
        { event: 'PreToolUse', matcher: 'Bash', command: 'node ./hooks/check.mjs', timeout: 5 },
        { event: 'Stop', command: 'echo stop' },
      ],
    });
  });

  it('applies interface overrides and locale translations without changing capability identifiers', async () => {
    await mkdir(join(root, 'skills', 'directory-skill'), { recursive: true });
    await writeFile(
      join(root, 'skills', 'directory-skill', 'SKILL.md'),
      '---\nname: runtime-skill\ndescription: Original skill description\n---\n\nBody',
      'utf8',
    );
    await writeFile(
      join(root, 'kimi.plugin.json'),
      JSON.stringify({
        name: 'demo',
        skills: ['./skills'],
        interface: {
          defaultLocale: 'zh-CN',
          locales: './locales/',
          mcpOverrides: {
            mac: {
              displayName: 'Friendly MCP',
              description: 'Friendly MCP description',
              iconUrl: 'https://example.com/friendly-mcp.png',
            },
          },
          skillOverrides: {
            'directory-skill': {
              displayName: 'Friendly skill',
              description: 'Friendly skill description',
            },
          },
        },
        mcpServers: {
          mac: { command: 'sh', args: ['./bin/kimi-cu-mcp'] },
        },
      }),
      'utf8',
    );
    await mkdir(join(root, 'locales'), { recursive: true });
    await writeFile(
      join(root, 'locales', 'en-US.json'),
      JSON.stringify({
        mcpOverrides: {
          mac: {
            displayName: 'English MCP',
            description: 'English MCP description',
          },
        },
        skillOverrides: {
          'directory-skill': {
            displayName: 'English skill',
            description: 'English skill description',
          },
        },
      }),
      'utf8',
    );
    await writeFile(
      join(root, 'locales', 'en.json'),
      JSON.stringify({
        skillOverrides: {
          'directory-skill': { displayName: 'Base English skill' },
        },
      }),
      'utf8',
    );
    await writeFile(
      join(root, 'locales', 'zh-TW.json'),
      JSON.stringify({
        skillOverrides: {
          'directory-skill': { displayName: 'Taiwan skill' },
        },
      }),
      'utf8',
    );
    await writeFile(
      join(root, 'locales', 'zh.json'),
      JSON.stringify({
        skillOverrides: {
          'directory-skill': { displayName: 'Base Chinese skill' },
        },
      }),
      'utf8',
    );
    const manager = new PluginManager({ kimiHomeDir: home });

    await manager.load();
    const info = manager.info('demo');
    const english = manager.info('demo', 'en');
    const chinese = manager.info('demo', 'zh-CN');

    expect(info?.skills).toEqual([
      {
        name: 'runtime-skill',
        displayName: 'Friendly skill',
        description: 'Friendly skill description',
      },
    ]);
    expect(info?.mcpServers[0]).toMatchObject({
      name: 'mac',
      displayName: 'Friendly MCP',
      description: 'Friendly MCP description',
      iconUrl: 'https://example.com/friendly-mcp.png',
      runtimeName: 'plugin-demo:mac',
      transport: 'stdio',
      command: 'sh',
    });
    expect(english?.skills).toEqual([
      {
        name: 'runtime-skill',
        displayName: 'Base English skill',
        description: 'Friendly skill description',
      },
    ]);
    expect(english?.mcpServers[0]).toMatchObject({
      name: 'mac',
      displayName: 'Friendly MCP',
      description: 'Friendly MCP description',
      iconUrl: 'https://example.com/friendly-mcp.png',
      runtimeName: 'plugin-demo:mac',
      transport: 'stdio',
      command: 'sh',
    });
    expect(chinese?.skills).toEqual([
      {
        name: 'runtime-skill',
        displayName: 'Base Chinese skill',
        description: 'Friendly skill description',
      },
    ]);
    expect(info?.manifest?.interface?.skillOverrides?.['directory-skill']?.displayName).toBe(
      'Friendly skill',
    );
    expect(info?.manifest?.interface?.mcpOverrides?.['mac']?.iconUrl).toBe(
      'https://example.com/friendly-mcp.png',
    );
  });

  it('matches language-only locales to regional translations and preserves the manifest default', async () => {
    await mkdir(join(root, 'skills', 'directory-skill'), { recursive: true });
    await writeFile(
      join(root, 'skills', 'directory-skill', 'SKILL.md'),
      '---\nname: runtime-skill\ndescription: Original skill description\n---\n\nBody',
      'utf8',
    );
    await writeFile(
      join(root, 'kimi.plugin.json'),
      JSON.stringify({
        name: 'demo',
        skills: ['./skills'],
        interface: {
          defaultLocale: 'zh-CN',
          locales: './locales/',
          mcpOverrides: {
            mac: { displayName: '中文 MCP', description: '中文 MCP 描述' },
          },
          skillOverrides: {
            'directory-skill': { displayName: '中文技能', description: '中文技能描述' },
          },
        },
        mcpServers: {
          mac: { command: 'sh', args: ['./bin/kimi-cu-mcp'] },
        },
      }),
      'utf8',
    );
    await mkdir(join(root, 'locales'), { recursive: true });
    await writeFile(
      join(root, 'locales', 'en-US.json'),
      JSON.stringify({
        mcpOverrides: {
          mac: { displayName: 'English MCP', description: 'English MCP description' },
        },
        skillOverrides: {
          'directory-skill': {
            displayName: 'English skill',
            description: 'English skill description',
          },
        },
      }),
      'utf8',
    );
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();

    for (const locale of ['en', 'en-US', 'en-GB']) {
      const info = manager.info('demo', locale);
      expect(info?.skills).toEqual([
        {
          name: 'runtime-skill',
          displayName: 'English skill',
          description: 'English skill description',
        },
      ]);
      expect(info?.mcpServers[0]).toMatchObject({
        name: 'mac',
        displayName: 'English MCP',
        description: 'English MCP description',
      });
    }

    for (const locale of [undefined, 'zh', 'zh-CN']) {
      const info = manager.info('demo', locale);
      expect(info?.skills).toEqual([
        {
          name: 'runtime-skill',
          displayName: '中文技能',
          description: '中文技能描述',
        },
      ]);
      expect(info?.mcpServers[0]).toMatchObject({
        name: 'mac',
        displayName: '中文 MCP',
        description: '中文 MCP 描述',
      });
    }
  });

  it('reuses cached archives and inspections across locales, restarts, and installation', async () => {
    const fixture = await makeZip('cache-demo', '1.0.0', 'cache-skill', async (sourceRoot) => {
      await mkdir(join(sourceRoot, 'locales'), { recursive: true });
      await writeFile(
        join(sourceRoot, 'kimi.plugin.json'),
        JSON.stringify({
          name: 'cache-demo',
          version: '1.0.0',
          skills: ['./skills'],
          interface: {
            locales: './locales/',
            skillOverrides: {
              'cache-skill': { displayName: '默认技能', description: '默认描述' },
            },
          },
        }),
        'utf8',
      );
      await writeFile(
        join(sourceRoot, 'locales', 'en-US.json'),
        JSON.stringify({
          skillOverrides: {
            'cache-skill': { displayName: 'English skill', description: 'English description' },
          },
        }),
        'utf8',
      );
    });
    try {
      const sha256sum = createHash('sha256').update(fixture.buffer).digest('hex');
      const source = 'https://example.test/cache-demo.zip';
      const fetchImpl = vi.fn(createAssetDownload(fixture.buffer).fetch);
      const discoverSkills = vi.fn(discoverFileSkills);
      const options = { expectedSha256: sha256sum, expectedPluginId: 'cache-demo', fetchImpl };
      const manager = new PluginManager({ kimiHomeDir: home, discoverSkills });

      const chinese = await manager.inspect(source, { ...options, locale: 'zh-CN' });
      const english = await manager.inspect(source, { ...options, locale: 'en' });

      expect(chinese.skills[0]).toMatchObject({ displayName: '默认技能', description: '默认描述' });
      expect(english.skills[0]).toMatchObject({
        displayName: 'English skill',
        description: 'English description',
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(discoverSkills).toHaveBeenCalledTimes(1);
      const archivePath = join(home, 'plugins', 'cache', 'archives', `${sha256sum}.zip`);
      await expect(readFile(archivePath)).resolves.toEqual(fixture.buffer);

      const restarted = new PluginManager({ kimiHomeDir: home, discoverSkills });
      const afterRestart = await restarted.inspect(source, { ...options, locale: 'en-US' });

      expect(afterRestart.skills[0]).toMatchObject({ displayName: 'English skill' });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(discoverSkills).toHaveBeenCalledTimes(2);

      await restarted.install(source, options);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(restarted.get('cache-demo')?.manifest?.version).toBe('1.0.0');
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('validates the expected plugin ID when an inspection archive is already cached', async () => {
    const fixture = await makeZip('actual-id');
    try {
      const expectedSha256 = createHash('sha256').update(fixture.buffer).digest('hex');
      const source = 'https://example.test/shared-archive.zip';
      const fetchImpl = vi.fn(createAssetDownload(fixture.buffer).fetch);
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.inspect(source, { expectedSha256, expectedPluginId: 'actual-id', fetchImpl });

      await expect(
        manager.inspect(source, { expectedSha256, expectedPluginId: 'different-id', fetchImpl }),
      ).rejects.toThrow('Plugin manifest ID mismatch');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('shares one in-flight archive download across concurrent previews and installation', async () => {
    const fixture = await makeZip('concurrent-cache', '1.0.0', 'concurrent-skill');
    try {
      const sha256sum = createHash('sha256').update(fixture.buffer).digest('hex');
      const services = createKimiServices();
      const source = services.pluginArchive('concurrent-cache.zip', fixture.buffer).url;
      const gate = services.holdNext('plugin-archive');
      const fetchImpl = vi.fn(services.fetch);
      const options = { expectedSha256: sha256sum, expectedPluginId: 'concurrent-cache', fetchImpl };
      const manager = new PluginManager({ kimiHomeDir: home });

      const chinese = manager.inspect(source, { ...options, locale: 'zh-CN' });
      const english = manager.inspect(source, { ...options, locale: 'en-US' });
      const installation = manager.install(source, options);
      try {
        await vi.waitFor(() => {
          expect(fetchImpl).toHaveBeenCalledTimes(1);
        });
      } finally {
        gate.release();
      }
      const [chineseResult, englishResult, installed] = await Promise.all([
        chinese,
        english,
        installation,
      ]);

      expect(chineseResult.skills[0]?.name).toBe('concurrent-skill');
      expect(englishResult.skills[0]?.name).toBe('concurrent-skill');
      expect(installed.id).toBe('concurrent-cache');
      services.verify();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('replaces a corrupt cached archive and uses a new archive when the hash changes', async () => {
    const fixture = await makeZip('recovery-cache');
    const nextFixture = await makeZip('recovery-cache', '2.0.0', 'next-skill');
    try {
      const sha256sum = createHash('sha256').update(fixture.buffer).digest('hex');
      const source = 'https://example.test/recovery-cache.zip';
      const fetchImpl = vi.fn(createAssetDownload(fixture.buffer).fetch);
      const options = { expectedSha256: sha256sum, expectedPluginId: 'recovery-cache', fetchImpl };
      const archivePath = join(home, 'plugins', 'cache', 'archives', `${sha256sum}.zip`);
      await new PluginManager({ kimiHomeDir: home }).inspect(source, options);
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      await writeFile(archivePath, 'corrupt archive');
      await new PluginManager({ kimiHomeDir: home }).inspect(source, options);

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      await expect(readFile(archivePath)).resolves.toEqual(fixture.buffer);

      const nextSha256 = createHash('sha256').update(nextFixture.buffer).digest('hex');
      const nextFetch = vi.fn(createAssetDownload(nextFixture.buffer).fetch);
      const next = await new PluginManager({ kimiHomeDir: home }).inspect(source, {
        expectedSha256: nextSha256,
        expectedPluginId: 'recovery-cache',
        fetchImpl: nextFetch,
      });

      expect(next.skills[0]?.name).toBe('next-skill');
      expect(nextFetch).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
      await rm(nextFixture.dir, { recursive: true, force: true });
    }
  });

  it('installs a local-path plugin into the managed root', async () => {
    const sourceRoot = await mkdtemp(join(tmpdir(), 'plugin-install-source-'));
    try {
      await writeFile(join(sourceRoot, 'kimi.plugin.json'), JSON.stringify({ name: 'other' }), 'utf8');
      const manager = new PluginManager({ kimiHomeDir: home });

      const record = await manager.install(sourceRoot);

      expect(record.id).toBe('other');
      expect(record.root).toContain(join(home, 'plugins', 'managed', 'other'));
      expect(manager.get('other')?.manifest?.name).toBe('other');
    } finally {
      await rm(sourceRoot, { recursive: true, force: true });
    }
  });

  it('installs a zip-url plugin', async () => {
    const sourceRoot = await mkdtemp(join(tmpdir(), 'plugin-zip-source-'));
    const services = await startKimiServices();
    try {
      await writeFile(join(sourceRoot, 'kimi.plugin.json'), JSON.stringify({ name: 'zip-plugin' }), 'utf8');
      const archive = services.pluginArchive('plugin.zip', await zipDirectory(sourceRoot));
      const manager = new PluginManager({ kimiHomeDir: home });

      const record = await manager.install(archive.url);
      services.verify();

      expect(record.id).toBe('zip-plugin');
      expect(record.source).toBe('zip-url');
      expect(manager.get('zip-plugin')?.manifest?.name).toBe('zip-plugin');
    } finally {
      await services.close();
      await rm(sourceRoot, { recursive: true, force: true });
    }
  });

  it('rejects a SHA mismatch before trying to extract the archive', async () => {
    const manager = new PluginManager({ kimiHomeDir: home });
    const fetchImpl = vi.fn(createAssetDownload('not a zip').fetch);

    await expect(
      manager.install('https://example.test/plugin.zip', {
        expectedSha256: '0'.repeat(64),
        expectedPluginId: 'demo',
        origin: 'marketplace',
        catalogId: 'demo',
        fetchImpl,
      }),
    ).rejects.toThrow('SHA-256 mismatch');
    expect(manager.get('demo')).toBeUndefined();
  });

  it('normalizes catalog and manifest IDs before installing and inspecting archives', async () => {
    const fixture = await makeZip('MY-PLUGIN');
    try {
      const manager = new PluginManager({ kimiHomeDir: home });
      const expectedSha256 = createHash('sha256').update(fixture.buffer).digest('hex');
      const source = 'https://example.test/case-plugin.zip';
      const options = {
        expectedSha256,
        expectedPluginId: 'my-plugin',
        fetchImpl: createAssetDownload(fixture.buffer).fetch,
      };

      await expect(manager.inspect(source, options)).resolves.toBeDefined();
      const record = await manager.install(source, options);
      expect(record.id).toBe('my-plugin');
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('rejects a manifest ID mismatch before publishing the managed copy', async () => {
    const fixture = await makeZip('actual-id');
    try {
      const manager = new PluginManager({ kimiHomeDir: home });
      const sha256sum = createHash('sha256').update(fixture.buffer).digest('hex');
      const fetchImpl = vi.fn(createAssetDownload(fixture.buffer).fetch);

      await expect(
        manager.install('https://example.test/plugin.zip', {
          expectedSha256: sha256sum,
          expectedPluginId: 'expected-id',
          origin: 'marketplace',
          catalogId: 'expected-id',
          fetchImpl,
        }),
      ).rejects.toThrow('Plugin manifest ID mismatch');
      expect(manager.get('actual-id')).toBeUndefined();
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('converts marketplace and custom reinstalls while preserving installedAt', async () => {
    const fixture = await makeZip('demo', '2.0.0');
    const customSource = await mkdtemp(join(tmpdir(), 'plugin-custom-reinstall-'));
    try {
      await writeFile(
        join(customSource, 'kimi.plugin.json'),
        JSON.stringify({ name: 'demo', version: '3.0.0' }),
        'utf8',
      );
      const manager = new PluginManager({ kimiHomeDir: home });
      const sha256sum = createHash('sha256').update(fixture.buffer).digest('hex');
      const fetchImpl = vi.fn(createAssetDownload(fixture.buffer).fetch);
      const source = 'https://example.test/plugin.zip';
      const installMarketplace = () =>
        manager.install(source, {
          expectedSha256: sha256sum,
          expectedPluginId: 'demo',
          origin: 'marketplace',
          catalogId: 'demo',
          fetchImpl,
        });

      const marketplace = await installMarketplace();
      const custom = await manager.install(customSource);
      expect(custom).toMatchObject({
        origin: 'custom',
        catalogId: undefined,
        installedAt: marketplace.installedAt,
        manifest: { version: '3.0.0' },
      });

      const reinstalled = await installMarketplace();
      expect(reinstalled).toMatchObject({
        origin: 'marketplace',
        catalogId: 'demo',
        installedAt: marketplace.installedAt,
        manifest: { version: '2.0.0' },
      });
      await manager.reload();
      expect(manager.summaries()[0]).toMatchObject({
        origin: 'marketplace',
        catalogId: 'demo',
        installedAt: marketplace.installedAt,
      });
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
      await rm(customSource, { recursive: true, force: true });
    }
  });

  it('installs a github plugin through codeload', async () => {
    const sourceRoot = await mkdtemp(join(tmpdir(), 'plugin-github-source-'));
    const zipPath = join(tmpdir(), `plugin-github-${Date.now()}.zip`);
    try {
      await writeFile(join(sourceRoot, 'kimi.plugin.json'), JSON.stringify({ name: 'github-plugin' }), 'utf8');
      await writeFile(zipPath, await zipDirectory(sourceRoot));
      const zip = await readFile(zipPath);
      const source = createGitHubSource({ repository: 'owner/repo', ref: 'v1', commits: ['1'.repeat(40)], archive: zip });
      const fetchMock = vi.fn(source.fetch);
      vi.stubGlobal('fetch', fetchMock);
      const manager = new PluginManager({ kimiHomeDir: home });

      const record = await manager.install('https://github.com/owner/repo/tree/v1');

      expect(record.id).toBe('github-plugin');
      expect(record.source).toBe('github');
      expect(record.github).toEqual({
        owner: 'owner',
        repo: 'repo',
        ref: { kind: 'branch', value: 'v1' },
        installedSha: '1111111111111111111111111111111111111111',
      });
      source.verify();
      expect(fetchMock).toHaveBeenCalledWith(
        'https://codeload.github.com/owner/repo/zip/1111111111111111111111111111111111111111',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      const stored = JSON.parse(
        await readFile(join(home, 'plugins', 'installed.json'), 'utf8'),
      ) as { plugins: Array<{ id: string; github?: { installedSha?: string } }> };
      expect(stored.plugins.find((plugin) => plugin.id === 'github-plugin')?.github?.installedSha)
        .toBe('1111111111111111111111111111111111111111');
      expect(manager.get('github-plugin')?.manifest?.name).toBe('github-plugin');
    } finally {
      await rm(sourceRoot, { recursive: true, force: true });
      await rm(zipPath, { force: true });
    }
  });

  it.each([
    { name: 'another', version: '2.0.0', reason: 'manifest ID mismatch' },
    { name: 'demo', version: 'next', reason: 'Cannot compare manifest versions' },
  ])('reports an invalid update manifest for $name@$version', async ({ name, version, reason }) => {
    const manager = new PluginManager({ kimiHomeDir: home });
    const services = createKimiServices();
    vi.stubGlobal('fetch', services.fetch);
    const fixture = await makeZip('demo');
    const remote = await makeZip(name, version);
    try {
      const { url } = services.pluginArchive('demo.zip', fixture.buffer);
      await manager.install(url);
      services.pluginArchive('demo.zip', remote.buffer);
      await expect(manager.checkPluginUpdate('demo')).rejects.toThrow(reason);
      services.verify();
    } finally {
      await services.close();
      await rm(fixture.dir, { recursive: true, force: true });
      await rm(remote.dir, { recursive: true, force: true });
    }
  });

  it('offers source updates for a tracked GitHub branch among fixed and marketplace installs', async () => {
    const repo = 'https://github.com/owner/repo';
    const github = { owner: 'owner', repo: 'repo', ref: { kind: 'branch', value: 'main' } };
    const plugins = [
      { id: 'branch', source: 'github', github, originalSource: `${repo}/tree/main` },
      {
        id: 'tag', source: 'github', originalSource: `${repo}/releases/tag/v1`,
        github: { ...github, ref: { kind: 'tag', value: 'v1' } },
      },
      { id: 'commit', source: 'github', github, originalSource: `${repo}/commit/${'1'.repeat(40)}` },
      { id: 'legacy', source: 'github', github },
      { id: 'market', origin: 'marketplace', source: 'github', github, originalSource: repo },
      { id: 'catalog', catalogId: 'catalog', source: 'zip-url', originalSource: 'https://example.com/demo.zip' },
      { id: 'local', source: 'local-path', originalSource: root },
    ].map((plugin) => ({ ...plugin, root, enabled: true, installedAt: '2026-01-01T00:00:00.000Z' }));
    await writeFile(join(home, 'plugins', 'installed.json'), JSON.stringify({ version: 1, plugins }));
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();
    const eligible = manager.summaries().filter((plugin) => plugin.canCheckUpdates);
    expect(eligible.map((plugin) => plugin.id)).toEqual(['branch']);
  });

  it('checks github plugin updates against latest release', async () => {
    await writeFile(
      join(home, 'plugins', 'installed.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: 'demo',
            root,
            source: 'github',
            enabled: true,
            installedAt: '2026-01-01T00:00:00.000Z',
            originalSource: 'https://github.com/owner/repo',
            github: { owner: 'owner', repo: 'repo', ref: { kind: 'branch', value: 'v1' } },
          },
        ],
      }),
      'utf8',
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        status: 302,
        ok: false,
        headers: new Headers({ location: 'https://github.com/owner/repo/releases/tag/v2' }),
      }),
    );
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();

    await expect(manager.checkUpdates()).resolves.toEqual([
      {
        id: 'demo',
        source: 'github',
        current: { kind: 'branch', value: 'v1' },
        latest: { kind: 'tag', value: 'v2' },
        displayVersion: 'v2',
        updateAvailable: true,
      },
    ]);
  });

  it('reports a pinned branch update only when its commit advances', async () => {
    await writeFile(
      join(home, 'plugins', 'installed.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: 'demo',
            root,
            source: 'github',
            enabled: true,
            installedAt: '2026-01-01T00:00:00.000Z',
            originalSource: 'https://github.com/owner/repo/tree/main',
            github: {
              owner: 'owner',
              repo: 'repo',
              ref: { kind: 'branch', value: 'main' },
              installedSha: '1111111111111111111111111111111111111111',
            },
          },
        ],
      }),
      'utf8',
    );
    const source = createGitHubSource({
      repository: 'owner/repo', ref: 'main', commits: ['1'.repeat(40), '1'.repeat(40), '2'.repeat(40)],
    });
    vi.stubGlobal('fetch', vi.fn(source.fetch));
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();

    await expect(manager.checkPluginUpdate('demo')).resolves.toEqual({});
    await expect(manager.checkUpdates()).resolves.toEqual([
      expect.objectContaining({ id: 'demo', updateAvailable: false }),
    ]);
    await expect(manager.checkUpdates()).resolves.toEqual([
      expect.objectContaining({
        id: 'demo',
        current: { kind: 'branch', value: 'main' },
        latest: { kind: 'branch', value: 'main' },
        updateAvailable: true,
      }),
    ]);
    source.verify();
  });

  it('treats legacy commit metadata without originalSource as pinned', async () => {
    const sha = '1111111111111111111111111111111111111111';
    await writeFile(
      join(home, 'plugins', 'installed.json'),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: 'demo',
            root,
            source: 'github',
            enabled: true,
            installedAt: '2026-01-01T00:00:00.000Z',
            github: { owner: 'owner', repo: 'repo', ref: { kind: 'sha', value: sha } },
          },
        ],
      }),
      'utf8',
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();

    await expect(manager.checkUpdates()).resolves.toEqual([
      expect.objectContaining({
        id: 'demo',
        latest: { kind: 'sha', value: sha },
        updateAvailable: false,
      }),
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps successful update results when another repository lookup fails', async () => {
    await writeFile(
      join(home, 'plugins', 'installed.json'),
      JSON.stringify({
        version: 1,
        plugins: ['good', 'offline'].map((id) => ({
          id,
          root,
          source: 'github',
          enabled: true,
          installedAt: '2026-01-01T00:00:00.000Z',
          github: {
            owner: 'owner',
            repo: id,
            ref: { kind: 'tag', value: 'v1' },
          },
        })),
      }),
      'utf8',
    );
    const github = createGitHubSource({ repository: 'owner/good', commits: [], releaseTag: 'v2' });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/offline/')) throw new Error('network offline');
      return github.fetch(input, init);
    }));
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();

    await expect(manager.checkUpdates()).resolves.toEqual([
      expect.objectContaining({ id: 'good', updateAvailable: true }),
    ]);
    github.verify();
  });

  it('migrates a plugin atomically while preserving legacy state', async () => {
    const legacyRoot = await mkdtemp(join(tmpdir(), 'plugin-legacy-'));
    const fixture = await makeZip('new-plugin', '2.0.0');
    try {
      await writeFile(
        join(legacyRoot, 'kimi.plugin.json'),
        JSON.stringify({ name: 'legacy', version: '1.0.0' }),
        'utf8',
      );
      await writeFile(
        join(home, 'plugins', 'installed.json'),
        JSON.stringify({
          version: 1,
          plugins: [
            {
              id: 'legacy',
              root: legacyRoot,
              source: 'zip-url',
              origin: 'marketplace',
              catalogId: 'legacy',
              enabled: false,
              installedAt: '2020-01-01T00:00:00.000Z',
              capabilities: { mcpServers: { mac: { enabled: false } } },
            },
          ],
        }),
        'utf8',
      );
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      const sha256sum = createHash('sha256').update(fixture.buffer).digest('hex');
      const fetchImpl = vi.fn(createAssetDownload(fixture.buffer).fetch);

      const record = await manager.install('https://example.test/new-plugin.zip', {
        expectedSha256: sha256sum,
        expectedPluginId: 'new-plugin',
        origin: 'marketplace',
        catalogId: 'new-plugin',
        migrateFrom: 'legacy',
        fetchImpl,
      });

      expect(record).toMatchObject({
        id: 'new-plugin',
        enabled: false,
        installedAt: '2020-01-01T00:00:00.000Z',
        origin: 'marketplace',
        catalogId: 'new-plugin',
        capabilities: { mcpServers: { mac: { enabled: false } } },
      });
      expect(manager.get('legacy')).toBeUndefined();
      const stored = JSON.parse(
        await readFile(join(home, 'plugins', 'installed.json'), 'utf8'),
      ) as { plugins: Array<{ id: string }> };
      expect(stored.plugins.map((plugin) => plugin.id)).toEqual(['new-plugin']);
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('keeps the legacy plugin when migration validation fails', async () => {
    const legacyRoot = await mkdtemp(join(tmpdir(), 'plugin-legacy-'));
    const fixture = await makeZip('new-plugin', '2.0.0');
    try {
      await writeFile(
        join(legacyRoot, 'kimi.plugin.json'),
        JSON.stringify({ name: 'legacy', version: '1.0.0' }),
        'utf8',
      );
      await writeFile(
        join(home, 'plugins', 'installed.json'),
        JSON.stringify({
          version: 1,
          plugins: [
            {
              id: 'legacy',
              root: legacyRoot,
              source: 'zip-url',
              origin: 'marketplace',
              catalogId: 'legacy',
              enabled: false,
              installedAt: '2020-01-01T00:00:00.000Z',
            },
          ],
        }),
        'utf8',
      );
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      const fetchImpl = vi.fn(createAssetDownload(fixture.buffer).fetch);

      await expect(
        manager.install('https://example.test/new-plugin.zip', {
          expectedSha256: '0'.repeat(64),
          expectedPluginId: 'new-plugin',
          origin: 'marketplace',
          catalogId: 'new-plugin',
          migrateFrom: 'legacy',
          fetchImpl,
        }),
      ).rejects.toThrow('SHA-256 mismatch');
      expect(manager.get('new-plugin')).toBeUndefined();
      expect(manager.get('legacy')).toMatchObject({
        enabled: false,
        installedAt: '2020-01-01T00:00:00.000Z',
      });
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('materializes the canonical WebBridge plugin and target skill before committing migration', async () => {
    const legacyRoot = await makeLegacyWebbridge();
    const fixture = await makeZip('kimi-browser-extension', '2.0.0', 'kimi-webbridge');
    try {
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();

      const { record, summary } = await installWebbridge(manager, fixture);

      expect(record).toMatchObject({
        id: 'kimi-browser-extension',
        enabled: false,
        installedAt: '2020-01-01T00:00:00.000Z',
        state: 'ok',
        skillCount: 1,
        capabilities: { mcpServers: { mac: { enabled: false } } },
      });
      expect(summary).toEqual({ added: [], removed: [], errors: [] });
      expect(manager.get('kimi-webbridge')).toBeUndefined();
      const stored = JSON.parse(
        await readFile(join(home, 'plugins', 'installed.json'), 'utf8'),
      ) as { plugins: Array<{ id: string }> };
      expect(stored.plugins.map((plugin) => plugin.id)).toEqual(['kimi-browser-extension']);
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it.each([
    { label: 'missing', skillName: undefined },
    { label: 'wrong', skillName: 'other-skill' },
  ])('keeps the legacy WebBridge record when the new package has a $label target skill', async ({ skillName }) => {
    const legacyRoot = await makeLegacyWebbridge();
    const fixture = await makeZip('kimi-browser-extension', '2.0.0', skillName);
    try {
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      const before = await readFile(join(home, 'plugins', 'installed.json'), 'utf8');

      await expect(installWebbridge(manager, fixture)).rejects.toThrow(
        'does not provide required skill "kimi-webbridge"',
      );

      expect(manager.get('kimi-browser-extension')).toBeUndefined();
      expect(manager.get('kimi-webbridge')).toMatchObject({
        enabled: false,
        installedAt: '2020-01-01T00:00:00.000Z',
        capabilities: { mcpServers: { mac: { enabled: false } } },
      });
      await expect(readFile(join(home, 'plugins', 'installed.json'), 'utf8')).resolves.toBe(before);
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('ignores unrelated plugin reload errors when validating the WebBridge migration', async () => {
    const legacyRoot = await makeLegacyWebbridge();
    const brokenRoot = await mkdtemp(join(tmpdir(), 'plugin-broken-'));
    const fixture = await makeZip('kimi-browser-extension', '2.0.0', 'kimi-webbridge');
    try {
      const installedPath = join(home, 'plugins', 'installed.json');
      const installed = JSON.parse(await readFile(installedPath, 'utf8')) as {
        plugins: Array<Record<string, unknown>>;
      };
      installed.plugins.push({
        id: 'broken-plugin',
        root: brokenRoot,
        source: 'local-path',
        enabled: true,
        installedAt: '2020-01-01T00:00:00.000Z',
      });
      await mkdir(join(brokenRoot, 'skills'), { recursive: true });
      await writeFile(
        join(brokenRoot, 'kimi.plugin.json'),
        JSON.stringify({ name: 'broken-plugin', version: '1.0.0', skills: ['./skills'] }),
        'utf8',
      );
      await writeFile(installedPath, JSON.stringify(installed), 'utf8');
      let breakDiscovery = false;
      const manager = new PluginManager({
        kimiHomeDir: home,
        discoverSkills: async (roots) => {
          if (breakDiscovery && roots.some((root) => root.path.includes('plugin-broken-'))) {
            throw new Error('unrelated discovery failed');
          }
          return discoverFileSkills(roots);
        },
      });
      await manager.load();
      breakDiscovery = true;

      const result = await installWebbridge(manager, fixture);

      expect(result.record.state).toBe('ok');
      expect(result.summary.errors).toEqual([
        expect.objectContaining({ id: 'broken-plugin' }),
      ]);
      expect(manager.get('kimi-browser-extension')?.state).toBe('ok');
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(brokenRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('restores the legacy record and managed copy when WebBridge reload materialization fails', async () => {
    const legacyRoot = await makeLegacyWebbridge();
    const fixture = await makeZip('kimi-browser-extension', '2.0.0', 'kimi-webbridge');
    try {
      let discoveries = 0;
      const manager = new PluginManager({
        kimiHomeDir: home,
        discoverSkills: async (roots) => {
          discoveries += 1;
          if (discoveries === 2) throw new Error('reload materialize failed');
          return discoverFileSkills(roots);
        },
      });
      await manager.load();
      const before = await readFile(join(home, 'plugins', 'installed.json'), 'utf8');

      await expect(installWebbridge(manager, fixture)).rejects.toThrow(
        /failed to reload after installation.*reload materialize failed/,
      );

      expect(manager.get('kimi-browser-extension')).toBeUndefined();
      expect(manager.get('kimi-webbridge')).toMatchObject({
        enabled: false,
        installedAt: '2020-01-01T00:00:00.000Z',
      });
      const restored = await readFile(join(home, 'plugins', 'installed.json'), 'utf8');
      expect(JSON.parse(restored)).toEqual(JSON.parse(before));
      await expect(
        readFile(
          join(home, 'plugins', 'managed', 'kimi-browser-extension', 'kimi.plugin.json'),
          'utf8',
        ),
      ).rejects.toThrow();
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('rejects migration when the target skill is absent from the reloaded canonical plugin', async () => {
    const legacyRoot = await makeLegacyWebbridge();
    const fixture = await makeZip('kimi-browser-extension', '2.0.0', 'kimi-webbridge');
    try {
      let discoveries = 0;
      const manager = new PluginManager({
        kimiHomeDir: home,
        discoverSkills: async (roots) => {
          discoveries += 1;
          if (discoveries === 2) {
            return { skills: [], variants: [], skipped: [], scannedRoots: [], scannedDirectories: [] };
          }
          return discoverFileSkills(roots);
        },
      });
      await manager.load();

      await expect(installWebbridge(manager, fixture)).rejects.toThrow(
        /failed to reload after installation.*does not provide required skill "kimi-webbridge"/,
      );

      expect(manager.get('kimi-browser-extension')).toBeUndefined();
      expect(manager.get('kimi-webbridge')).toMatchObject({
        enabled: false,
        installedAt: '2020-01-01T00:00:00.000Z',
      });
      const stored = JSON.parse(
        await readFile(join(home, 'plugins', 'installed.json'), 'utf8'),
      ) as { plugins: Array<{ id: string }> };
      expect(stored.plugins.map((plugin) => plugin.id)).toEqual(['kimi-webbridge']);
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it('reports compensation failure while restoring the in-memory legacy WebBridge record', async () => {
    const legacyRoot = await makeLegacyWebbridge();
    const fixture = await makeZip('kimi-browser-extension', '2.0.0', 'kimi-webbridge');
    try {
      let discoveries = 0;
      const manager = new PluginManager({
        kimiHomeDir: home,
        discoverSkills: async (roots) => {
          discoveries += 1;
          if (discoveries === 2) {
            await mkdir(join(home, 'plugins', 'installed.json.tmp'));
            throw new Error('reload materialize failed');
          }
          return discoverFileSkills(roots);
        },
      });
      await manager.load();

      const failure = await installWebbridge(manager, fixture).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain(
        'previous plugin state could not be fully restored',
      );
      expect((failure as Error).cause).toBeInstanceOf(AggregateError);
      expect(manager.get('kimi-browser-extension')).toBeUndefined();
      expect(manager.get('kimi-webbridge')).toMatchObject({
        enabled: false,
        installedAt: '2020-01-01T00:00:00.000Z',
      });
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  describe('updating a plugin whose folder is in use', () => {
    const platform = process.platform;

    beforeEach(async () => {
      home = await realpath(home);
      await rm(join(home, 'plugins', 'installed.json'));
    });

    afterEach(() => {
      inUseFolders.clear();
      Object.defineProperty(process, 'platform', { value: platform });
    });

    async function installVersion(manager: PluginManager, name: string, version: string): Promise<string> {
      await writeFile(join(root, 'kimi.plugin.json'), JSON.stringify({ name, version }), 'utf8');
      return (await manager.install(root)).root;
    }

    async function versionIn(folder: string): Promise<string> {
      const manifest = JSON.parse(await readFile(join(folder, 'kimi.plugin.json'), 'utf8')) as { version: string };
      return manifest.version;
    }

    function installedFolders(): Promise<string[]> {
      return readdir(join(home, 'plugins', 'managed'));
    }

    it('installs the update beside the folder on Windows and keeps the running copy whole', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      const running = await installVersion(manager, 'demo', '1.0.0');
      inUseFolders.add(running);

      const updated = await installVersion(manager, 'demo', '2.0.0');

      expect(updated).not.toBe(running);
      expect(await versionIn(running)).toBe('1.0.0');
      const restarted = new PluginManager({ kimiHomeDir: home });
      await restarted.load();
      expect(restarted.get('demo')).toMatchObject({ root: updated, state: 'ok', manifest: { version: '2.0.0' } });
    });

    it('returns to the usual folder and removes old copies once nothing uses them', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      const first = await installVersion(manager, 'demo', '1.0.0');
      inUseFolders.add(first);
      const second = await installVersion(manager, 'demo', '2.0.0');
      inUseFolders.add(second);
      const third = await installVersion(manager, 'demo', '3.0.0');
      expect((await installedFolders()).toSorted()).toEqual([first, second, third].map((folder) => basename(folder)).toSorted());

      inUseFolders.clear();
      const fourth = await installVersion(manager, 'demo', '4.0.0');

      expect(fourth).toBe(first);
      expect(await versionIn(fourth)).toBe('4.0.0');
      expect(await installedFolders()).toEqual(['demo']);
    });

    it('leaves plugins with similar names alone when it removes old copies', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      for (const name of ['demo@team', 'demo-extra']) await installVersion(manager, name, '1.0.0');
      inUseFolders.add(await installVersion(manager, 'demo', '1.0.0'));
      await installVersion(manager, 'demo', '2.0.0');

      await manager.remove('demo');

      expect((await installedFolders()).toSorted()).toEqual(['demo-extra', 'demo@team']);
    });

    it('reports the error on other systems instead of installing beside the folder', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      const running = await installVersion(manager, 'demo', '1.0.0');
      inUseFolders.add(running);

      await expect(installVersion(manager, 'demo', '2.0.0')).rejects.toThrow('EBUSY');

      expect(manager.get('demo')).toMatchObject({ root: running, manifest: { version: '1.0.0' } });
      expect(await installedFolders()).toEqual(['demo']);
    });

    it.skipIf(platform !== 'win32')('updates a plugin while a program runs in its folder', async () => {
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      const running = await installVersion(manager, 'demo', '1.0.0');
      const program = spawn(process.execPath, ['-e', "process.stdin.resume(); console.log('ready')"], { cwd: running });
      await once(program.stdout, 'data');
      try {
        const updated = await installVersion(manager, 'demo', '2.0.0');

        expect(dirname(updated)).toBe(dirname(running));
        expect(await versionIn(updated)).toBe('2.0.0');
        expect(await versionIn(running)).toBe('1.0.0');
      } finally {
        program.stdin.end();
        await once(program, 'exit');
      }

      expect(await installVersion(manager, 'demo', '3.0.0')).toBe(running);
      expect(await installedFolders()).toEqual(['demo']);
    });
  });

  it('persists enabled state changes', async () => {
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();

    await manager.setEnabled('demo', false);

    expect(manager.get('demo')?.enabled).toBe(false);
    const stored = JSON.parse(await readFile(join(home, 'plugins', 'installed.json'), 'utf8')) as {
      plugins: Array<{ id: string; enabled: boolean }>;
    };
    expect(stored.plugins).toEqual([expect.objectContaining({ id: 'demo', enabled: false })]);
  });

  it('refuses a plugin source it cannot verify before touching what is installed', async () => {
    const manager = new PluginManager({ kimiHomeDir: home });
    await manager.load();
    const installedFile = await readFile(join(home, 'plugins', 'installed.json'), 'utf8');
    const verified = { expectedSha256: '0'.repeat(64), expectedPluginId: 'demo' };

    await expect(manager.install(root, verified)).rejects.toThrow(
      'Marketplace plugin installation requires an HTTP(S) ZIP source',
    );
    await expect(manager.inspect(root, verified)).rejects.toThrow(
      'Marketplace plugin inspection requires an HTTP(S) ZIP source',
    );
    await expect(
      manager.installAndReload(root, { expectedPluginId: 'demo', migrateFrom: 'demo' }),
    ).rejects.toThrow('Plugin migration source and target must differ (both are "demo")');
    await expect(manager.install(join(root, 'kimi.plugin.json'))).rejects.toThrow(
      `Plugin root is not a directory: ${join(root, 'kimi.plugin.json')}`,
    );
    await expect(manager.update('demo')).rejects.toThrow(
      'Plugin "demo" has no recorded install source to update from',
    );

    expect(manager.list().map((record) => record.id)).toEqual(['demo']);
    await expect(readFile(join(home, 'plugins', 'installed.json'), 'utf8')).resolves.toBe(installedFile);
  });

  it.each([
    {
      label: 'has no manifest',
      files: { 'README.md': 'hello' },
      message: /^Cannot inspect plugin from .+: .*(?:kimi\.plugin\.json|manifest)/i,
    },
    {
      label: 'has a manifest without a name',
      files: { 'kimi.plugin.json': '{"version":"1.0.0"}' },
      message: /^Cannot inspect plugin from .+: .*"name"/,
    },
    {
      label: 'is another plugin',
      files: { 'kimi.plugin.json': '{"name":"other"}' },
      message: 'Plugin manifest ID mismatch: expected "board", got "other"',
    },
    {
      label: 'reads skills from outside its folder',
      files: { 'kimi.plugin.json': '{"name":"board","skills":["./../skills"]}' },
      message: 'Plugin "board" has an invalid manifest',
    },
  ])('explains why a plugin that $label cannot be previewed', async ({ files, message }) => {
    const source = await mkdtemp(join(root, 'preview-'));
    for (const [name, content] of Object.entries(files)) await writeFile(join(source, name), content, 'utf8');
    const manager = new PluginManager({ kimiHomeDir: home });

    await expect(manager.inspect(source, { expectedPluginId: 'board' })).rejects.toThrow(message);
  });

  it('points at the plugin folder when a local folder or an archive holds several plugins', async () => {
    const source = await realpath(await mkdtemp(join(root, 'collection-')));
    await writeFile(join(source, 'README.md'), 'Plugins of the team', 'utf8');
    for (const id of ['board', 'chart']) {
      await mkdir(join(source, 'packages', id), { recursive: true });
      await writeFile(join(source, 'packages', id, 'kimi.plugin.json'), JSON.stringify({ name: id }), 'utf8');
    }
    const manager = new PluginManager({ kimiHomeDir: home });
    const found = 'but found 2 plugins in subdirectories (packages/board, packages/chart)';

    const local = await manager.install(source).catch((error: unknown) => String(error));
    expect(local).toContain(found);
    expect(local).toContain(`e.g. ${join(source, 'packages', 'board')}`);

    const archive = createAssetDownload(await zipDirectory(source));
    const zipped = await manager
      .install('https://example.test/collection.zip', { fetchImpl: archive.fetch })
      .catch((error: unknown) => String(error));
    expect(zipped).toContain(found);
    expect(zipped).toContain('Install a specific plugin subdirectory');
    expect(manager.list()).toEqual([]);

    await expect(manager.install(join(source, 'packages', 'board'))).resolves.toMatchObject({ id: 'board' });
  });

  it('updates a GitHub plugin only after the followed release or branch received a new commit', async () => {
    const [first, second] = ['1'.repeat(40), '2'.repeat(40)];
    const oldPackage = await makeZip('board', '1.0.0');
    const newPackage = await makeZip('board', '1.1.0');
    try {
      const install = createGitHubSource({ repository: 'acme/board', releaseTag: 'v1', commits: [first], archive: oldPackage.buffer });
      vi.stubGlobal('fetch', install.fetch);
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();
      const installed = await manager.install('https://github.com/acme/board');
      expect(installed.github).toMatchObject({ ref: { kind: 'tag', value: 'v1' }, installedSha: first });

      const unchanged = createGitHubSource({ repository: 'acme/board', releaseTag: 'v1', commits: [first] });
      vi.stubGlobal('fetch', unchanged.fetch);
      await expect(manager.update('board')).resolves.toBe(installed);
      unchanged.verify();

      const moved = createGitHubSource({
        repository: 'acme/board',
        releaseTag: 'v1',
        commits: [second, second],
        archive: newPackage.buffer,
      });
      vi.stubGlobal('fetch', moved.fetch);
      await expect(manager.update('board')).resolves.toMatchObject({
        id: 'board',
        manifest: { version: '1.1.0' },
        github: { installedSha: second },
        installedAt: installed.installedAt,
      });
      moved.verify();
    } finally {
      await rm(oldPackage.dir, { recursive: true, force: true });
      await rm(newPackage.dir, { recursive: true, force: true });
    }
  });

  it('refuses a WebBridge migration to a package whose manifest is broken', async () => {
    const legacyRoot = await makeLegacyWebbridge();
    const fixture = await makeZip('kimi-browser-extension', '2.0.0', 'kimi-webbridge', async (sourceRoot) => {
      await writeFile(
        join(sourceRoot, 'kimi.plugin.json'),
        JSON.stringify({ name: 'kimi-browser-extension', skills: ['./skills', './../outside'] }),
        'utf8',
      );
    });
    try {
      const manager = new PluginManager({ kimiHomeDir: home });
      await manager.load();

      await expect(installWebbridge(manager, fixture)).rejects.toThrow(
        /^Plugin "kimi-browser-extension" has an unhealthy manifest: .*skills/,
      );
      expect(manager.list().map((record) => record.id)).toEqual(['kimi-webbridge']);
    } finally {
      await rm(legacyRoot, { recursive: true, force: true });
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });
});
