import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { call, reply, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import { loadManagedPlugins } from '#/features/managedPolicy/managedPlugins';
import { PluginManifestFileSchema } from '#/features/plugin/app/manifest';
import { parsePluginMarketplace } from '#/features/plugin/app/marketplace';
import {
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IBootstrapService,
  IPluginService,
  IPluginUiGovernanceService,
  parseManifest,
  PluginManager,
  UI_PLUGINS_FLAG_ENV,
} from '#/index';

import { stubBootstrap } from '../../../app/bootstrap/stubs';
import {
  appService,
  openTestAgent,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../../harness';

const engineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

async function writePluginDir(
  baseDir: string,
  folderName: string,
  manifest: Record<string, unknown>,
  options: {
    readonly legacyDirManifest?: boolean;
    readonly files?: Readonly<Record<string, unknown>>;
  } = {},
): Promise<string> {
  const pluginDir = path.join(baseDir, folderName);
  await mkdir(path.join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    path.join(pluginDir, 'dist', 'index.js'),
    'export async function activate() {}\n',
    'utf8',
  );
  for (const [rel, content] of Object.entries(options.files ?? {})) {
    const abs = path.join(pluginDir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(
      abs,
      typeof content === 'string' ? content : JSON.stringify(content, null, 2),
      'utf8',
    );
  }
  const manifestRel = options.legacyDirManifest ? '.kimi-plugin/plugin.json' : 'kimi.plugin.json';
  const manifestAbs = path.join(pluginDir, manifestRel);
  await mkdir(path.dirname(manifestAbs), { recursive: true });
  await writeFile(manifestAbs, JSON.stringify(manifest, null, 2), 'utf8');
  return realpath(pluginDir);
}

describe('plugin manifest id + display name separation and legacy compatibility', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-id-name-'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('parses and installs manifests with top-level id and free-text multilingual name without displayName', async () => {
    const pluginDir = await writePluginDir(tempRoot, 'sprint-board', {
      id: 'Kimi-Code-Sprint-Board',
      name: 'Sprint Board（冲刺看板）',
      version: '1.0.0',
      apiVersion: 1,
      main: './dist/index.js',
      pages: [{ id: 'overview', title: 'Overview' }],
    });

    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.manifest?.id).toBe('Kimi-Code-Sprint-Board');
    expect(parsed.manifest?.name).toBe('Sprint Board（冲刺看板）');
    expect(parsed.manifest?.displayName).toBe('Sprint Board（冲刺看板）');
    expect(parsed.manifest?.interface?.displayName).toBe('Sprint Board（冲刺看板）');
    expect(
      PluginManifestFileSchema.safeParse({
        id: 'kimi-code-sprint-board',
        name: 'Sprint Board（冲刺看板）',
      }).success,
    ).toBe(true);

    const manager = new PluginManager({ kimiHomeDir: path.join(tempRoot, 'home') });
    await manager.load();
    const record = await manager.install(pluginDir);
    expect(record.id).toBe('kimi-code-sprint-board');

    const summary = manager.summaries()[0]!;
    expect(summary.id).toBe('kimi-code-sprint-board');
    expect(summary.displayName).toBe('Sprint Board（冲刺看板）');

    const info = manager.info('kimi-code-sprint-board')!;
    expect(info.id).toBe('kimi-code-sprint-board');
    expect(info.displayName).toBe('Sprint Board（冲刺看板）');

    const preview = await manager.inspect(pluginDir, {});
    expect(preview.target?.id).toBe('kimi-code-sprint-board');
    expect(preview.target?.displayName).toBe('Sprint Board（冲刺看板）');
  });

  it('resolves displayName ?? name ?? id when id is present and validates malformed id values', async () => {
    const idOnlyDir = await writePluginDir(tempRoot, 'id-only', {
      id: 'kimi-code-id-only',
      version: '1.0.0',
    });
    const idOnlyParsed = await parseManifest(idOnlyDir);
    expect(idOnlyParsed.diagnostics).toEqual([]);
    expect(idOnlyParsed.manifest?.id).toBe('kimi-code-id-only');
    expect(idOnlyParsed.manifest?.displayName).toBe('kimi-code-id-only');

    const overrideDir = await writePluginDir(tempRoot, 'display-override', {
      id: 'kimi-code-override',
      name: 'Fallback Name',
      displayName: 'Explicit Display Name',
    });
    const overrideParsed = await parseManifest(overrideDir);
    expect(overrideParsed.diagnostics).toEqual([]);
    expect(overrideParsed.manifest?.displayName).toBe('Explicit Display Name');

    const blankIdDir = await writePluginDir(tempRoot, 'blank-id', {
      id: '   ',
      name: 'Sprint Board',
    });
    const blankIdParsed = await parseManifest(blankIdDir);
    expect(blankIdParsed.manifest).toBeUndefined();
    expect(blankIdParsed.diagnostics).toEqual([{ severity: 'error', message: '"id" is required' }]);

    const badIdDir = await writePluginDir(tempRoot, 'bad-id', {
      id: 'Sprint Board With Spaces',
      name: 'Sprint Board',
    });
    const badIdParsed = await parseManifest(badIdDir);
    expect(badIdParsed.manifest).toBeUndefined();
    expect(badIdParsed.diagnostics[0]).toMatchObject({
      severity: 'error',
      message: expect.stringContaining('"id" must match'),
    });
  });

  it('keeps legacy id-less manifests 100% backward-compatible', async () => {
    const legacyWithDisplay = await writePluginDir(tempRoot, 'legacy-plugin', {
      name: 'legacy-plugin',
      displayName: 'Legacy',
      version: '1.0.0',
    });
    const legacyOnly = await writePluginDir(
      tempRoot,
      'legacy-only',
      { name: 'legacy-only', version: '0.9.0' },
      { legacyDirManifest: true },
    );
    const invalidLegacy = await writePluginDir(tempRoot, 'invalid-legacy', {
      name: 'Legacy With Spaces',
    });

    const parsedWithDisplay = await parseManifest(legacyWithDisplay);
    expect(parsedWithDisplay.diagnostics).toEqual([]);
    expect(parsedWithDisplay.manifest?.id).toBe('legacy-plugin');
    expect(parsedWithDisplay.manifest?.name).toBe('legacy-plugin');
    expect(parsedWithDisplay.manifest?.displayName).toBe('Legacy');

    const parsedOnly = await parseManifest(legacyOnly);
    expect(parsedOnly.diagnostics).toEqual([]);
    expect(parsedOnly.manifest?.id).toBe('legacy-only');
    expect(parsedOnly.manifest?.name).toBe('legacy-only');
    expect(parsedOnly.manifest?.displayName).toBeUndefined();

    const parsedInvalid = await parseManifest(invalidLegacy);
    expect(parsedInvalid.manifest).toBeUndefined();
    expect(parsedInvalid.diagnostics[0]).toMatchObject({
      severity: 'error',
      message: expect.stringContaining('"name" must match'),
    });

    const manager = new PluginManager({ kimiHomeDir: path.join(tempRoot, 'home') });
    await manager.load();
    await manager.install(legacyWithDisplay);
    await manager.install(legacyOnly);

    const byId = new Map(manager.summaries().map((item) => [item.id, item]));
    expect(byId.get('legacy-plugin')?.displayName).toBe('Legacy');
    expect(byId.get('legacy-only')?.displayName).toBe('legacy-only');
  });

  it('supports "name" in locales/<lang>.json and official marketplace locale blocks alongside managed policy plugins', async () => {
    const localizedDir = await writePluginDir(
      tempRoot,
      'localized-sprint',
      {
        id: 'kimi-code-sprint-board',
        name: 'Sprint Board',
        locales: './locales',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'board', title: 'Sprint Board' }],
      },
      {
        files: {
          'locales/zh-CN.json': {
            name: '冲刺看板',
            description: '敏捷冲刺看板',
            pages: { board: '冲刺看板' },
          },
        },
      },
    );

    const manager = new PluginManager({ kimiHomeDir: path.join(tempRoot, 'home') });
    await manager.load();
    await manager.install(localizedDir);

    expect(manager.summaries('zh-CN')[0]?.displayName).toBe('冲刺看板');
    expect(manager.summaries('zh-CN')[0]?.description).toBe('敏捷冲刺看板');
    expect(manager.summaries('en-US')[0]?.displayName).toBe('Sprint Board');

    const catalog = parsePluginMarketplace(
      JSON.stringify({
        plugins: [
          {
            id: 'kimi-code-sprint-board',
            name: 'Sprint Board',
            source: 'https://releases.example.com/kimi-code-sprint-board-1.0.0.zip',
            locale: {
              'zh-CN': {
                name: '冲刺看板',
                shortDescription: '团队看板',
              },
            },
          },
        ],
      }),
      {
        raw: 'https://catalog.example.com/marketplace.json',
        kind: 'remote',
        resolved: 'https://catalog.example.com/marketplace.json',
      },
    );
    expect(catalog.plugins[0]?.id).toBe('kimi-code-sprint-board');
    expect(catalog.plugins[0]?.displayName).toBe('Sprint Board');
    expect(catalog.plugins[0]?.locale?.['zh-CN']).toMatchObject({
      displayName: '冲刺看板',
      shortDescription: '团队看板',
    });

    const managedRoot = path.join(tempRoot, 'managed-root');
    await writePluginDir(path.join(managedRoot, 'plugins'), 'sprint-policy', {
      id: 'Kimi-Code-Org-Policy',
      name: 'Org Policy（组织策略）',
      systemPrompt: 'Follow org release checklist.',
    });
    const loadedManaged = loadManagedPlugins({
      rootDir: managedRoot,
      policy: {},
      trust: { _serviceBrand: undefined, checkPaths: () => new Map() },
      diagnostics: [],
    });
    expect(loadedManaged.plugins.map((p) => p.id)).toEqual(['kimi-code-org-policy']);
  });

  engineTest(
    'supports id + free-text name in plugin_scaffold, plugin_validate, and plugin_install_or_reload',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const scaffoldDir = path.join(tempRoot, 'scaffolded-sprint-board');
      const manualDir = await writePluginDir(tempRoot, 'manual-sprint-board', {
        id: 'kimi-code-manual-board',
        name: 'Manual Board（手动看板）',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        pages: [{ id: 'home', title: 'Manual Board' }],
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
            call(
              'plugin_scaffold',
              {
                pluginDir: scaffoldDir,
                id: 'kimi-code-sprint-board',
                name: 'Sprint Board（冲刺看板）',
                slots: ['page'],
              },
              { invalid: true },
            ),
          ),
          reply(
            call('plugin_validate', { pluginDir: scaffoldDir }, { invalid: true }),
            call('plugin_validate', { pluginDir: manualDir }, { invalid: true }),
            call('plugin_install_or_reload', { pluginDir: scaffoldDir }, { invalid: true }),
            call('plugin_install_or_reload', { pluginDir: manualDir }, { invalid: true }),
          ),
          (req) => {
            toolOutput = req.view.messages.map((m) => m.text).join('\n');
            return say('validated and installed');
          },
        );

        await agent.rpc.prompt({
          input: [{ type: 'text', text: 'Scaffold and validate sprint board plugins' }],
        });
        await agent.untilTurnEnd();

        const generatedManifest = JSON.parse(
          await readFile(path.join(scaffoldDir, 'kimi.plugin.json'), 'utf8'),
        ) as Record<string, unknown>;
        expect(generatedManifest['id']).toBe('kimi-code-sprint-board');
        expect(generatedManifest['name']).toBe('Sprint Board（冲刺看板）');
        expect(generatedManifest['displayName']).toBeUndefined();

        expect(toolOutput).toContain('"pluginId": "kimi-code-sprint-board"');
        expect(toolOutput).toContain('"pluginId": "kimi-code-manual-board"');

        const installed = await agent.get(IPluginService).listPlugins();
        const byId = new Map(installed.map((item) => [item.id, item]));
        expect(byId.get('kimi-code-sprint-board')?.displayName).toBe('Sprint Board（冲刺看板）');
        expect(byId.get('kimi-code-manual-board')?.displayName).toBe('Manual Board（手动看板）');

        verifyModelOnce(model);
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
      }
    },
  );
});
