import { describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PluginManager } from '@moonshot-ai/agent-core-v2';

import {
  createHost,
  migrateLegacyWatchlist,
  resolveWatchlistPath,
} from '../../../../plugins/official/kimi-datasource/bin/kimi-datasource.mjs';

const USER_WATCHLIST = '[{"code":"000001.SZ","name":"平安银行"}]';
const USER_STATE = '{"tokens":42}';

describe('managed plugin data preservation', () => {
  it('carries the watchlist and declared files into the replaced managed root', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'kimi-plugin-data-'));
    try {
      const home = join(tempDir, 'home');
      const first = join(tempDir, 'v1');
      const second = join(tempDir, 'v2');

      await writePlugin(first, { name: 'kimi-datasource', version: '1.0.0' });
      await writePlugin(second, { name: 'kimi-datasource', version: '2.0.0' });

      const manager = new PluginManager({ kimiHomeDir: home });
      const installed = await manager.install(first);
      await writeFile(join(installed.root, 'watchlist.json'), USER_WATCHLIST, 'utf8');
      await writeFile(join(installed.root, 'state.json'), USER_STATE, 'utf8');

      const updated = await manager.install(second);

      expect(await readFile(join(updated.root, 'watchlist.json'), 'utf8')).toBe(USER_WATCHLIST);
      expect(await readFile(join(updated.root, 'state.json'), 'utf8')).toBe(USER_STATE);

      const target = resolveWatchlistPath(createHost({ env: { KIMI_CODE_HOME: home } }));
      expect(await migrateLegacyWatchlist(join(updated.root, 'watchlist.json'), target)).toBe(true);
      expect(await readFile(target, 'utf8')).toBe(USER_WATCHLIST);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('does not carry files the plugin never declared', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'kimi-plugin-data-'));
    try {
      const home = join(tempDir, 'home');
      const first = join(tempDir, 'v1');
      const second = join(tempDir, 'v2');

      await writePlugin(first, { name: 'kimi-datasource', version: '1.0.0' });
      await writePlugin(second, { name: 'kimi-datasource', version: '2.0.0' });

      const manager = new PluginManager({ kimiHomeDir: home });
      const installed = await manager.install(first);
      await writeFile(join(installed.root, 'scratch.txt'), 'stale', 'utf8');

      const updated = await manager.install(second);

      await expect(readFile(join(updated.root, 'scratch.txt'), 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

async function writePlugin(
  root: string,
  manifest: { readonly name: string; readonly version: string },
): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, 'kimi.plugin.json'),
    JSON.stringify({ ...manifest, persistentFiles: ['./state.json'] }),
    'utf8',
  );
  await writeFile(join(root, 'watchlist.json'), '[]', 'utf8');
  await writeFile(join(root, 'state.json'), '{}', 'utf8');
}
