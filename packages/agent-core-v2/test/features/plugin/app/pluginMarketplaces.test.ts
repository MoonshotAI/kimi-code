import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { call, reply, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import {
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IBootstrapService,
  IPluginUiGovernanceService,
  parseManifest,
  PluginManager,
  UI_PLUGINS_FLAG_ENV,
} from '#/index';

import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { appService, openTestAgent, testkitAgentFixtures, type TestkitAgentFixtures } from '../../../harness';

const engineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

async function writePlugin(
  baseDir: string,
  manifest: Record<string, unknown>,
  files: Record<string, unknown> = {},
): Promise<string> {
  const pluginDir = path.join(baseDir, String(manifest['name']));
  await mkdir(path.join(pluginDir, 'dist'), { recursive: true });
  await writeFile(path.join(pluginDir, 'dist', 'index.js'), 'export async function activate() {}\n');
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(pluginDir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, JSON.stringify(content, null, 2));
  }
  await writeFile(path.join(pluginDir, 'kimi.plugin.json'), JSON.stringify(manifest, null, 2));
  return realpath(pluginDir);
}

const CATALOG_MANIFEST = {
  name: 'acme-catalog',
  displayName: 'Acme Catalog',
  version: '1.0.0',
  locales: './locales',
  marketplaces: [
    { id: 'acme-internal', title: 'Acme Internal', url: 'https://catalog.example.com/marketplace.json' },
    { id: 'acme-lab', title: 'Acme Lab', url: 'http://10.0.0.8:8080/index.json' },
  ],
  permissions: { scopes: ['plugins:manage'] },
};

describe('kimi.plugin.json marketplaces', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-marketplaces-'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('parses declared marketplaces and localizes their titles', async () => {
    const pluginDir = await writePlugin(tempRoot, CATALOG_MANIFEST, {
      'locales/zh-CN.json': { marketplaces: { 'acme-internal': { title: 'Acme 内部市场' } } },
    });
    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.manifest?.ui?.marketplaces).toEqual(CATALOG_MANIFEST.marketplaces);

    const manager = new PluginManager({ kimiHomeDir: path.join(tempRoot, 'home') });
    await manager.load();
    await manager.install(pluginDir);
    expect(manager.summaries('zh-CN')[0]?.ui?.marketplaces?.map((m) => m.title)).toEqual([
      'Acme 内部市场',
      'Acme Lab',
    ]);
    expect(manager.summaries('en-US')[0]?.ui?.marketplaces?.[0]?.title).toBe('Acme Internal');
  });

  it.each([
    ['file:///tmp/marketplace.json'],
    ['https://user:secret@catalog.example.com/marketplace.json'],
    ['/tmp/marketplace.json'],
    ['ftp://catalog.example.com/marketplace.json'],
  ])('rejects marketplace url %s', async (url) => {
    const pluginDir = await writePlugin(tempRoot, {
      ...CATALOG_MANIFEST,
      locales: undefined,
      marketplaces: [{ id: 'bad', title: 'Bad', url }],
    });
    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics.some((d) => d.severity === 'error' && d.message.includes('marketplaces'))).toBe(true);
    expect(parsed.manifest?.ui).toBeUndefined();
  });

  it('rejects duplicate marketplace ids', async () => {
    const pluginDir = await writePlugin(tempRoot, {
      ...CATALOG_MANIFEST,
      locales: undefined,
      marketplaces: [CATALOG_MANIFEST.marketplaces[0], CATALOG_MANIFEST.marketplaces[0]],
    });
    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics).toContainEqual({
      severity: 'error',
      message: 'Duplicate "marketplaces" id "acme-internal"',
    });
  });

  engineTest('plugin_validate requires plugins:manage for declared marketplaces', async ({ model }) => {
    vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
    const goodDir = await writePlugin(tempRoot, { ...CATALOG_MANIFEST, locales: undefined });
    const badDir = await writePlugin(tempRoot, {
      ...CATALOG_MANIFEST,
      name: 'acme-unscoped',
      locales: undefined,
      permissions: undefined,
    });
    const agent = await openTestAgent({ model }, [
      appService(
        IBootstrapService,
        stubBootstrap(path.join(tempRoot, 'kimi-home'), { [UI_PLUGINS_FLAG_ENV]: '1' }),
      ),
    ]);
    try {
      agent.get(IAgentPermissionModeService).setMode('auto');
      await agent.get(IAgentPluginDevService).setActive(true);
      let toolOutput = '';
      model.script(
        reply(
          call('plugin_validate', { pluginDir: goodDir }, { invalid: true }),
          call('plugin_validate', { pluginDir: badDir }, { invalid: true }),
        ),
        (req) => {
          toolOutput = req.view.messages.map((m) => m.text).join('\n');
          return say('validated');
        },
      );
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'Validate both catalogs' }] });
      await agent.untilTurnEnd();

      const goodReport = toolOutput.slice(0, toolOutput.indexOf('acme-unscoped'));
      expect(goodReport).toContain('"valid": true');
      expect(goodReport).not.toContain('Scope \\"plugins:manage\\" is declared');
      expect(toolOutput).toContain('is missing \\"plugins:manage\\"');
      verifyModelOnce(model);
    } finally {
      await agent.get(IPluginUiGovernanceService).flush();
      await agent.dispose();
    }
  });
});
