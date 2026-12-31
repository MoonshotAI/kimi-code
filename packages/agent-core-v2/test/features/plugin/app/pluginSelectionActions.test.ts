import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseManifest, PluginManager } from '#/index';

async function writePlugin(
  baseDir: string,
  name: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<string> {
  const dir = path.join(baseDir, name);
  await mkdir(path.join(dir, 'dist'), { recursive: true });
  await writeFile(path.join(dir, 'dist', 'index.js'), 'export async function activate() {}\n', 'utf8');
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
  await writeFile(path.join(dir, 'kimi.plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return realpath(dir);
}

describe('plugin selectionActions manifest & localization', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'kimi-sel-actions-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('inherits manifest.icon, supports inline locale-map titles and local icons, and rejects unsafe or oversized configs', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#1783ff"/></svg>';
    const validDir = await writePlugin(
      tempDir,
      'notes',
      {
        id: 'kimi-code-notes',
        name: 'kimi-code-notes',
        icon: './icon.svg',
        main: './dist/index.js',
        selectionActions: [
          { id: 'add-to-notes', title: { 'zh-CN': '添加到笔记', en: 'Add to Notes' } },
          { id: 'pin', title: 'Pin', icon: 'bookmark' },
        ],
      },
      { 'icon.svg': svg },
    );
    const parsed = await parseManifest(validDir);
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(parsed.manifest?.ui?.selectionActions).toEqual([
      {
        id: 'add-to-notes',
        title: 'Add to Notes',
        icon: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
      },
      { id: 'pin', title: 'Pin', icon: 'bookmark' },
    ]);
    expect(parsed.interfaceLocales?.['zh-CN']?.ui?.selectionActions?.['add-to-notes']).toBe('添加到笔记');

    const badCases: Array<Record<string, unknown>> = [
      { id: 'dup', name: 'dup', main: './dist/index.js', selectionActions: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] },
      { id: 'many', name: 'many', main: './dist/index.js', selectionActions: [1, 2, 3, 4, 5].map((n) => ({ id: `a${n}`, title: `A${n}` })) },
      { id: 'no-main', name: 'no-main', selectionActions: [{ id: 'a', title: 'A' }] },
      { id: 'http-icon', name: 'http-icon', main: './dist/index.js', selectionActions: [{ id: 'a', title: 'A', icon: 'https://example.com/a.svg' }] },
      { id: 'data-icon', name: 'data-icon', main: './dist/index.js', selectionActions: [{ id: 'a', title: 'A', icon: 'data:image/svg+xml;utf8,<svg/>' }] },
      { id: 'js-icon', name: 'js-icon', main: './dist/index.js', selectionActions: [{ id: 'a', title: 'A', icon: 'javascript:alert(1)' }] },
      { id: 'trav-icon', name: 'trav-icon', main: './dist/index.js', selectionActions: [{ id: 'a', title: 'A', icon: '../outside.svg' }] },
    ];
    for (const [i, bad] of badCases.entries()) {
      const res = await parseManifest(await writePlugin(tempDir, `bad-${i}`, bad));
      expect(res.manifest?.ui).toBeUndefined();
      expect(res.diagnostics.some((d) => d.severity === 'error')).toBe(true);
    }
  });

  it('localizes selectionActions titles from locales/*.json in PluginManager.summaries', async () => {
    const pluginDir = await writePlugin(
      tempDir,
      'loc-notes',
      {
        id: 'kimi-code-notes',
        name: 'kimi-code-notes',
        locales: './locales',
        main: './dist/index.js',
        selectionActions: [{ id: 'add-to-notes', title: '添加到笔记' }],
      },
      {
        'locales/en.json': JSON.stringify({ selectionActions: { 'add-to-notes': 'Add to Notes' } }),
        'locales/zh-CN.json': JSON.stringify({ selectionActions: { 'add-to-notes': '添加到笔记' } }),
      },
    );
    const manager = new PluginManager({ kimiHomeDir: path.join(tempDir, 'home') });
    await manager.load();
    await manager.install(pluginDir);

    expect(manager.summaries('en-US')[0]?.ui?.selectionActions).toEqual([
      { id: 'add-to-notes', title: 'Add to Notes', icon: 'plugin' },
    ]);
    expect(manager.summaries('zh-CN')[0]?.ui?.selectionActions).toEqual([
      { id: 'add-to-notes', title: '添加到笔记', icon: 'plugin' },
    ]);
  });
});
