import { watch as realFsWatch, type FSWatcher } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { call, reply, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import {
  checkPluginApiVersionCompatibility,
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IBootstrapService,
  IPluginUiGovernanceService,
  isWatchedUiFileName,
  KNOWN_PLUGIN_ICON_NAMES,
  parseManifest,
  PluginManager,
  runStaticPluginValidation,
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

async function writeSamplePlugin(
  rootBase: string,
  dirName: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<string> {
  const dir = path.join(rootBase, dirName);
  await mkdir(path.join(dir, 'dist'), { recursive: true });
  await writeFile(
    path.join(dir, 'dist', 'index.js'),
    files['dist/index.js'] ?? 'export async function activate() {}\n',
    'utf8',
  );
  for (const [relPath, content] of Object.entries(files)) {
    if (relPath === 'dist/index.js') continue;
    const target = path.join(dir, relPath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
  await writeFile(path.join(dir, 'kimi.plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return realpath(dir);
}

describe('plugin manifest forward compatibility, icon static validation, locale/image hot reload, and activationEvents', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'kimi-manifest-compat-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('strips unknown manifest fields and loads cleanly at runtime while flagging unknown fields and typos in plugin_validate', async () => {
    const forwardPluginDir = await writeSamplePlugin(
      tempDir,
      'forward-compat-sample',
      {
        id: 'sample-forward-plugin',
        name: 'Sample Forward Plugin',
        version: '1.2.0',
        apiVersion: 1,
        icon: 'activity',
        main: './dist/index.js',
        activationEvents: ['onStartup', 'onSessionOpen', 'onToolCall:Bash', 'onFutureHostEvent:v2'],
        futureTopCapability: { experimental: true },
        permisions: { scopes: ['session:write'] },
        pages: [
          {
            id: 'dashboard',
            title: 'Dashboard',
            icon: 'credit-card',
            futureBadgeTone: 'accent',
          },
        ],
        panels: [
          {
            id: 'metrics',
            title: 'Metrics',
            icon: 'message-circle',
            keepAlive: true,
            futureDefaultWidth: 420,
          },
        ],
        sessionCards: [
          {
            id: 'summary',
            title: 'Summary',
            order: 5,
            futureCollapsibleHeader: true,
          },
        ],
        marketplaces: [
          {
            id: 'sample-hub',
            title: 'Sample Hub',
            url: 'https://catalog.example.com/plugins.json',
            futureFeaturedFlag: true,
          },
        ],
        settings: [
          {
            key: 'mode',
            title: 'Mode',
            type: 'select',
            default: 'fast',
            futurePlaceholder: 'Pick mode',
            options: [{ label: 'Fast', value: 'fast', futureOptionTag: 'recommended' }],
          },
        ],
        permissions: {
          scopes: ['plugins:manage'],
          futurePermissionBucket: ['alpha'],
        },
      },
    );

    const parsed = await parseManifest(forwardPluginDir);
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(parsed.manifest?.id).toBe('sample-forward-plugin');
    expect(parsed.manifest?.activationEvents).toEqual([
      'onStartup',
      'onSessionOpen',
      'onToolCall:Bash',
    ]);
    expect(parsed.manifest?.ui?.pages).toEqual([
      { id: 'dashboard', title: 'Dashboard', icon: 'credit-card' },
    ]);
    expect(parsed.manifest?.ui?.panels).toEqual([
      { id: 'metrics', title: 'Metrics', icon: 'message-circle', keepAlive: true },
    ]);
    expect(parsed.manifest?.ui?.sessionCards).toEqual([
      { id: 'summary', title: 'Summary', order: 5 },
    ]);
    expect(parsed.manifest?.ui?.marketplaces).toEqual([
      { id: 'sample-hub', title: 'Sample Hub', url: 'https://catalog.example.com/plugins.json' },
    ]);
    expect(parsed.manifest?.ui?.permissions).toEqual({
      scopes: ['plugins:manage'],
    });

    const mgr = new PluginManager({ kimiHomeDir: path.join(tempDir, 'runtime-home') });
    await mgr.load();
    await mgr.install(forwardPluginDir);
    const summary = mgr.summaries()[0];
    expect(summary?.id).toBe('sample-forward-plugin');
    expect(summary?.state).toBe('ok');
    expect(summary?.hasErrors).toBe(false);
    expect(summary?.ui?.activationEvents).toEqual([
      'onStartup',
      'onSessionOpen',
      'onToolCall:Bash',
    ]);

    const futureApiParsed = await parseManifest(
      await writeSamplePlugin(tempDir, 'future-api', {
        id: 'sample-api-v99',
        name: 'Future API',
        apiVersion: 99,
        main: './dist/index.js',
      }),
    );
    expect(
      checkPluginApiVersionCompatibility(futureApiParsed.manifest?.apiVersion, '1.0.0').compatible,
    ).toBe(false);

    const validation = await runStaticPluginValidation(forwardPluginDir);
    expect(validation.valid).toBe(true);
    expect(validation.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Unknown manifest field "futureTopCapability"'),
        expect.stringContaining('Unknown manifest field "permisions" (did you mean "permissions"?)'),
        expect.stringContaining('Unknown manifest field "pages[0].futureBadgeTone"'),
        expect.stringContaining('Unknown manifest field "panels[0].futureDefaultWidth"'),
        expect.stringContaining('Unknown manifest field "sessionCards[0].futureCollapsibleHeader"'),
        expect.stringContaining('Unknown manifest field "marketplaces[0].futureFeaturedFlag"'),
        expect.stringContaining('Unknown manifest field "settings[0].futurePlaceholder"'),
        expect.stringContaining('Unknown manifest field "settings[0].options[0].futureOptionTag"'),
        expect.stringContaining('Unknown manifest field "permissions.futurePermissionBucket"'),
        expect.stringContaining('Unknown activation event "onFutureHostEvent:v2"'),
      ]),
    );
  });

  engineTest(
    'validates known Lucide icon names cleanly and warns with similar suggestions on unknown icon names via plugin_validate',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const requiredLucideIcons = [
        'activity',
        'credit-card',
        'message-circle',
        'message-square',
        'file-text',
        'git-pull-request',
        'git-branch',
        'terminal',
        'check-circle',
        'alert-circle',
        'sliders',
        'layers',
        'clock',
        'user',
        'users',
        'shield',
        'zap',
        'database',
        'globe',
        'book-open',
        'cpu',
        'eye',
      ];
      for (const iconName of requiredLucideIcons) {
        expect(KNOWN_PLUGIN_ICON_NAMES).toContain(iconName);
      }

      const validIconsDir = await writeSamplePlugin(
        tempDir,
        'valid-icons-plugin',
        {
          id: 'sample-valid-icons',
          name: 'Valid Icons',
          version: '0.1.0',
          apiVersion: 1,
          icon: 'activity',
          main: './dist/index.js',
          pages: requiredLucideIcons.slice(0, 11).map((ic, idx) => ({
            id: `page-${idx}`,
            title: `Page ${idx}`,
            icon: ic,
          })),
          panels: [
            ...requiredLucideIcons.slice(11).map((ic, idx) => ({
              id: `panel-${idx}`,
              title: `Panel ${idx}`,
              icon: ic,
            })),
            { id: 'panel-local-svg', title: 'Local SVG', icon: './assets/custom.svg' },
          ],
        },
        {
          'assets/custom.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>',
        },
      );

      const unknownIconsDir = await writeSamplePlugin(tempDir, 'unknown-icons-plugin', {
        id: 'sample-unknown-icons',
        name: 'Unknown Icons',
        version: '0.1.0',
        apiVersion: 1,
        icon: 'actvity',
        main: './dist/index.js',
        pages: [{ id: 'billing', title: 'Billing', icon: 'credit-cards-typo' }],
        panels: [{ id: 'chat', title: 'Chat', icon: 'mystery-nonexistent-glyph' }],
      });

      const validReport = await runStaticPluginValidation(validIconsDir);
      expect(validReport.valid).toBe(true);
      expect(validReport.warnings).toEqual([]);

      const agent = await openTestAgent({ model }, [
        appService(
          IBootstrapService,
          stubBootstrap(path.join(tempDir, 'kimi-home'), { [UI_PLUGINS_FLAG_ENV]: '1' }),
        ),
      ]);
      try {
        agent.get(IAgentPermissionModeService).setMode('auto');
        await agent.get(IAgentPluginDevService).setActive(true);
        let serializedOutput = '';
        model.script(
          reply(call('plugin_validate', { pluginDir: unknownIconsDir }, { invalid: true })),
          (req) => {
            serializedOutput = req.view.messages.map((m) => m.text).join('\n');
            return say('done');
          },
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Validate unknown icons' }] });
        await agent.untilTurnEnd();

        expect(serializedOutput).toContain('"valid": true');
        expect(serializedOutput).toContain('Unknown built-in icon \\"actvity\\" in \\"icon\\"');
        expect(serializedOutput).toContain('activity');
        expect(serializedOutput).toContain(
          'Unknown built-in icon \\"credit-cards-typo\\" in \\"pages[0].icon\\"',
        );
        expect(serializedOutput).toContain('credit-card');
        expect(serializedOutput).toContain(
          'Unknown built-in icon \\"mystery-nonexistent-glyph\\" in \\"panels[0].icon\\"',
        );
        verifyModelOnce(model);
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
      }
    },
  );

  it('watches .json (including locales/zh-CN.json) and webp/jpg/jpeg/gif assets to trigger automatic hot reload', async () => {
    expect(isWatchedUiFileName('zh-CN.json')).toBe(true);
    expect(isWatchedUiFileName('hero.webp')).toBe(true);
    expect(isWatchedUiFileName('cover.jpg')).toBe(true);
    expect(isWatchedUiFileName('cover.jpeg')).toBe(true);
    expect(isWatchedUiFileName('demo.gif')).toBe(true);
    expect(isWatchedUiFileName('zh-CN.json.swp')).toBe(false);
    expect(isWatchedUiFileName('zh-CN.json~')).toBe(false);
    expect(isWatchedUiFileName('zh-CN.json.tmp')).toBe(false);
    expect(isWatchedUiFileName('.DS_Store')).toBe(false);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const watchCallbacks: Array<(event: string, filename: string | Buffer | null) => void> = [];
    const watchedPaths: string[] = [];
    const stubbedWatch = ((
      targetPath: string,
      options?: unknown,
      listener?: unknown,
    ): FSWatcher => {
      if (
        typeof options === 'object' &&
        options !== null &&
        (options as { recursive?: boolean }).recursive === true
      ) {
        throw new Error('Recursive watch unsupported on simulated platform');
      }
      watchedPaths.push(targetPath);
      const cb = (typeof options === 'function' ? options : listener) as
        | ((event: string, filename: string | Buffer | null) => void)
        | undefined;
      if (cb !== undefined) watchCallbacks.push(cb);
      const handle = {
        close: vi.fn(),
        on: () => handle,
        unref: () => handle,
      } as unknown as FSWatcher;
      return handle;
    }) as unknown as typeof realFsWatch;

    const reloadedPluginIds: string[] = [];
    const mgr = new PluginManager({
      kimiHomeDir: path.join(tempDir, 'watch-home'),
      isUiPluginsEnabled: () => true,
      watchFs: stubbedWatch,
      onAutoReloadPlugin: async (id) => {
        await mgr.reloadInstalled(id);
        reloadedPluginIds.push(id);
      },
    });

    try {
      const pluginSrc = await writeSamplePlugin(
        tempDir,
        'localized-sample',
        {
          id: 'sample-localized-board',
          name: 'Sample Board',
          version: '0.1.0',
          apiVersion: 1,
          locales: './locales',
          main: './dist/index.js',
          pages: [{ id: 'home', title: 'Sample Board' }],
        },
        {
          'locales/zh-CN.json': JSON.stringify({
            name: '示例看板 v1',
            pages: { home: '首页 v1' },
          }),
          'assets/banner.webp': 'RIFF-v1',
        },
      );

      await mgr.load();
      const record = await mgr.install(pluginSrc);
      expect(watchedPaths.some((p) => p.endsWith(`${path.sep}locales`))).toBe(true);
      expect(watchedPaths.some((p) => p.endsWith(`${path.sep}assets`))).toBe(true);
      expect(mgr.summaries('zh-CN')[0]?.displayName).toBe('示例看板 v1');

      const localesWatcherIndex = watchedPaths.findIndex((p) => p.endsWith(`${path.sep}locales`));
      const assetsWatcherIndex = watchedPaths.findIndex((p) => p.endsWith(`${path.sep}assets`));
      const rootWatcherCb = watchCallbacks[0]!;

      await mkdir(path.join(record.root, 'node_modules', 'dep'), { recursive: true });
      await writeFile(
        path.join(record.root, 'node_modules', 'dep', 'package.json'),
        '{"name":"dep"}',
        'utf8',
      );
      rootWatcherCb('change', 'node_modules/dep/package.json');
      await writeFile(path.join(record.root, 'locales', 'zh-CN.json.tmp'), '{}', 'utf8');
      watchCallbacks[localesWatcherIndex]!('change', 'zh-CN.json.tmp');
      await vi.advanceTimersByTimeAsync(450);
      await mgr.flushWatchChecks();
      expect(reloadedPluginIds).toEqual([]);

      await writeFile(
        path.join(record.root, 'locales', 'zh-CN.json'),
        JSON.stringify({
          name: '示例看板 v2',
          pages: { home: '首页 v2' },
        }),
        'utf8',
      );
      watchCallbacks[localesWatcherIndex]!('change', 'zh-CN.json');
      await vi.advanceTimersByTimeAsync(360);
      await mgr.flushWatchChecks();

      expect(reloadedPluginIds).toEqual(['sample-localized-board']);
      expect(mgr.summaries('zh-CN')[0]?.displayName).toBe('示例看板 v2');
      expect(mgr.summaries('zh-CN')[0]?.ui?.pages?.[0]?.title).toBe('首页 v2');

      await writeFile(path.join(record.root, 'assets', 'banner.webp'), 'RIFF-v2', 'utf8');
      watchCallbacks[assetsWatcherIndex]!('change', 'banner.webp');
      await vi.advanceTimersByTimeAsync(360);
      await mgr.flushWatchChecks();
      expect(reloadedPluginIds).toEqual(['sample-localized-board', 'sample-localized-board']);
    } finally {
      mgr.dispose();
      vi.useRealTimers();
    }
  });
});
