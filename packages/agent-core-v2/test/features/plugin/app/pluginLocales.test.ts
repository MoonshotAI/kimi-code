import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  parseManifest,
  PluginManager,
  PluginRuntimeToolService,
  renderPluginToolTitleTemplate,
  UI_PLUGINS_FLAG_ID,
} from '#/index';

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
    await writeFile(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
  await writeFile(path.join(pluginDir, 'kimi.plugin.json'), JSON.stringify(manifest, null, 2));
  return realpath(pluginDir);
}

const BOARD_MANIFEST = {
  name: 'locale-board',
  displayName: 'Locale Board',
  description: 'Sprint board',
  version: '1.0.0',
  apiVersion: 1,
  main: './dist/index.js',
  locales: './locales',
  pages: [{ id: 'overview', title: 'Overview' }],
  panels: [{ id: 'inspector', title: 'Inspector' }],
  sessionCards: [{ id: 'quota', title: 'Quota' }],
  settings: [
    { key: 'endpoint', title: 'Service Endpoint', description: 'HTTPS endpoint', type: 'string' },
    { key: 'compact', title: 'Compact Rows', type: 'boolean' },
  ],
};

const BOARD_LOCALES = {
  'locales/zh-CN.json': {
    displayName: '本地化看板',
    description: '冲刺看板',
    pages: { overview: '概览' },
    panels: { inspector: { title: '检查器' } },
    sessionCards: { quota: { title: '配额' } },
    settings: { endpoint: { title: '服务地址', description: 'HTTPS 地址' } },
  },
  'locales/en.json': {
    displayName: 'Localized Board',
    pages: { overview: { title: 'Board Overview' } },
    panels: { inspector: 'Task Inspector' },
    settings: { endpoint: { title: 'Endpoint URL' } },
  },
};

describe('flat kimi.plugin.json locales', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-locales-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('localizes summaries, info, and previews for the requested locale', async () => {
    const pluginDir = await writePlugin(tempRoot, BOARD_MANIFEST, BOARD_LOCALES);
    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics).toEqual([]);

    const manager = new PluginManager({ kimiHomeDir: path.join(tempRoot, 'home') });
    await manager.load();
    await manager.install(pluginDir);

    const zh = manager.summaries('zh-CN')[0]!;
    expect(zh.displayName).toBe('本地化看板');
    expect(zh.description).toBe('冲刺看板');
    expect(zh.ui?.pages?.[0]?.title).toBe('概览');
    expect(zh.ui?.panels?.[0]?.title).toBe('检查器');
    expect(zh.ui?.sessionCards?.[0]?.title).toBe('配额');
    expect(zh.ui?.settings?.[0]).toMatchObject({ title: '服务地址', description: 'HTTPS 地址' });
    expect(zh.ui?.settings?.[1]?.title).toBe('Compact Rows');

    const en = manager.summaries('en-US')[0]!;
    expect(en.displayName).toBe('Localized Board');
    expect(en.description).toBe('Sprint board');
    expect(en.ui?.pages?.[0]?.title).toBe('Board Overview');
    expect(en.ui?.panels?.[0]?.title).toBe('Task Inspector');
    expect(en.ui?.sessionCards?.[0]?.title).toBe('Quota');
    expect(en.ui?.settings?.[0]).toMatchObject({ title: 'Endpoint URL', description: 'HTTPS endpoint' });

    const fallback = manager.summaries()[0]!;
    expect(fallback.displayName).toBe('Locale Board');
    expect(fallback.ui?.pages?.[0]?.title).toBe('Overview');
    expect(fallback.ui?.panels?.[0]?.title).toBe('Inspector');
    expect(fallback.ui?.settings?.[0]?.title).toBe('Service Endpoint');

    const info = manager.info('locale-board', 'zh')!;
    expect(info.displayName).toBe('本地化看板');
    expect(info.ui?.pages?.[0]?.title).toBe('概览');

    const preview = await manager.inspect(pluginDir, { locale: 'zh-CN' });
    expect(preview.target?.displayName).toBe('本地化看板');
    expect(preview.ui?.panels?.[0]?.title).toBe('检查器');
    expect(preview.ui?.settings?.[0]?.title).toBe('服务地址');
  });

  it('prefers top-level locales over interface.locales and stays optional', async () => {
    const pluginDir = await writePlugin(
      tempRoot,
      {
        ...BOARD_MANIFEST,
        name: 'dual-locales',
        locales: './locales/',
        interface: { locales: './legacy-locales' },
      },
      {
        ...BOARD_LOCALES,
        'legacy-locales/zh-CN.json': { displayName: '旧版名称', pages: { overview: '旧版' } },
      },
    );
    const plain = await writePlugin(tempRoot, {
      name: 'plain-board',
      displayName: 'Plain Board',
      main: './dist/index.js',
      pages: [{ id: 'home', title: 'Home' }],
    });

    expect((await parseManifest(plain)).diagnostics).toEqual([]);

    const manager = new PluginManager({ kimiHomeDir: path.join(tempRoot, 'home') });
    await manager.load();
    await manager.install(pluginDir);
    await manager.install(plain);

    const byId = new Map(manager.summaries('zh-CN').map((summary) => [summary.id, summary]));
    expect(byId.get('dual-locales')?.displayName).toBe('本地化看板');
    expect(byId.get('dual-locales')?.ui?.pages?.[0]?.title).toBe('概览');
    expect(byId.get('plain-board')?.displayName).toBe('Plain Board');
    expect(byId.get('plain-board')?.ui?.pages?.[0]?.title).toBe('Home');
  });

  it('reports a warning for a non-directory locales path', async () => {
    const pluginDir = await writePlugin(
      tempRoot,
      { ...BOARD_MANIFEST, name: 'broken-locales', locales: './missing' },
    );
    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics).toEqual([
      { severity: 'warn', message: '"locales" path is not a directory' },
    ]);
    expect(parsed.interfaceLocales).toBeUndefined();
  });

  it('preserves custom translation keys in PluginSummary.interfaceLocales for sandbox ctx.i18n', async () => {
    const pluginDir = await writePlugin(
      tempRoot,
      {
        name: 'sample-notes',
        displayName: 'Sample Notes',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        locales: './locales',
        panels: [{ id: 'editor', title: 'Editor' }],
      },
      {
        'locales/zh-CN.json': {
          panels: { editor: '笔记编辑器' },
          editor: {
            greeting: '你好，{name}！',
            savedCount: '已保存 {count} 篇',
          },
          'toolbar.publish': '发布',
        },
        'locales/en-US.json': {
          panels: { editor: 'Notes Editor' },
          editor: {
            greeting: 'Hello, {name}!',
            savedCount: 'Saved {count} notes',
          },
          'toolbar.publish': 'Publish',
        },
      },
    );

    const manager = new PluginManager({ kimiHomeDir: path.join(tempRoot, 'home') });
    await manager.load();
    await manager.install(pluginDir);

    const summary = manager.summaries('zh-CN')[0]!;
    expect(summary.ui?.panels?.[0]?.title).toBe('笔记编辑器');
    expect(summary.interfaceLocales).toMatchObject({
      'zh-CN': {
        panels: { editor: '笔记编辑器' },
        editor: {
          greeting: '你好，{name}！',
          savedCount: '已保存 {count} 篇',
        },
        'toolbar.publish': '发布',
      },
      'en-US': {
        panels: { editor: 'Notes Editor' },
        editor: {
          greeting: 'Hello, {name}!',
          savedCount: 'Saved {count} notes',
        },
        'toolbar.publish': 'Publish',
      },
    });
  });

  it('renders dynamic plugin tool titleTemplate and static title safely on the server', async () => {
    expect(
      renderPluginToolTitleTemplate('Compile {{path}} ({{meta.mode}})', {
        path: 'docs/guide.md\nrm -rf /',
        meta: { mode: 'strict' },
      }),
    ).toBe('Compile docs/guide.md rm -rf / (strict)');
    expect(
      renderPluginToolTitleTemplate('Inspect {{__proto__.polluted}}', {
        path: 'safe.md',
      }),
    ).toBe('Inspect');

    const service = new PluginRuntimeToolService(
      {
        _serviceBrand: undefined,
        enabled: (id: string) => id === UI_PLUGINS_FLAG_ID,
      } as never,
      {
        _serviceBrand: undefined,
        onDidReload: () => ({ dispose() {} }),
        getPluginInfo: async () => ({
          id: 'sample-notes',
          enabled: true,
          state: 'ok',
          manifest: {
            name: 'sample-notes',
            ui: { permissions: { scopes: ['tools:register'] } },
          },
        }),
      } as never,
      {
        _serviceBrand: undefined,
        onDidChange: () => ({ dispose() {} }),
        hasActiveScope: async () => true,
        appendDiagnostic: async () => {},
      } as never,
    );

    await service.registerTool({
      connectionId: 'conn-1',
      pluginId: 'sample-notes',
      name: 'compile_note',
      description: 'Compile a markdown note',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
      title: 'Compile Note',
      titleTemplate: 'Compile {{path}}',
      execute: async () => ({ output: 'compiled' }),
    });

    await service.registerTool({
      connectionId: 'conn-1',
      pluginId: 'sample-notes',
      name: 'export_diagram',
      description: 'Export diagram preview',
      parameters: { type: 'object', properties: {} },
      title: 'Export Diagram',
      execute: async () => ({ output: 'exported' }),
    });

    const entries = service.listForSession('session-1');
    const compileEntry = entries.find((item) => item.name === 'compile_note')!;
    const exportEntry = entries.find((item) => item.name === 'export_diagram')!;
    expect(compileEntry.hasTitle).toBe(true);
    expect(compileEntry.title?.({ path: 'notes/roadmap.md' })).toBe('Compile notes/roadmap.md');
    expect(compileEntry.title?.({})).toBe('Compile');
    expect(exportEntry.hasTitle).toBe(true);
    expect(exportEntry.title?.({})).toBe('Export Diagram');
  });
});
