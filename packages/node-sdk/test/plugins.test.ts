import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { harnessFixtures, nextEvent, type HarnessFixtures } from './harness-fixtures';

const test = base.extend<HarnessFixtures>(harnessFixtures());

async function writePlugin(root: string, files: Readonly<Record<string, string>>): Promise<string> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

test('a program installs a plugin, switches it and its MCP server off and on, and removes it', async ({ harness, testHome }) => {
  const source = await writePlugin(join(testHome.root, 'finance'), {
    'kimi.plugin.json': JSON.stringify({
      name: 'finance',
      version: '1.0.0',
      commands: './commands/',
      mcpServers: { rates: { command: 'rates-server' } },
    }),
    'commands/report.md': '---\ndescription: Monthly report\n---\nWrite the report for $ARGUMENTS.\n',
  });

  const installed = await harness.installPlugin(source);

  expect(installed).toMatchObject({ id: 'finance', version: '1.0.0', enabled: true, state: 'ok', source: 'local-path', commandCount: 1, mcpServerCount: 1, enabledMcpServerCount: 1 });
  expect(await harness.listPlugins()).toEqual([installed]);
  expect(await harness.listPluginCommands()).toEqual([
    expect.objectContaining({ pluginId: 'finance', name: 'report', description: 'Monthly report' }),
  ]);
  expect((await harness.listMcpServers()).map(({ source: from, mutable, plugin }) => ({ from, mutable, id: plugin?.id }))).toEqual([{ from: 'plugin', mutable: false, id: 'finance' }]);

  await harness.setPluginMcpServerEnabled('finance', 'rates', false);
  expect(await harness.getPluginInfo('finance')).toMatchObject({ enabled: true, enabledMcpServerCount: 0, mcpServerCount: 1 });
  await harness.setPluginEnabled('finance', false);
  expect(await harness.getPluginInfo('finance')).toMatchObject({ enabled: false });
  expect(await harness.listPluginCommands()).toEqual([]);
  await harness.setPluginEnabled('finance', true);
  expect((await harness.listPluginCommands()).map(({ name }) => name)).toEqual(['report']);

  await harness.removePlugin('finance');
  expect(await harness.listPlugins()).toEqual([]);
  await expect(harness.getPluginInfo('finance')).rejects.toMatchObject({ code: 'plugin.not_found' });
});

test('a session manages the same plugins and runs their commands with the arguments filled in', async ({ harness, model, testHome }) => {
  model.script(say('Report written.'));
  const source = await writePlugin(join(testHome.root, 'finance'), {
    'kimi.plugin.json': JSON.stringify({ name: 'finance', commands: './commands/' }),
    'commands/report.md': 'Write the report for $ARGUMENTS.\n',
  });
  const session = await harness.createSession({ workDir: testHome.workspace });
  await session.installPlugin({ source });
  expect(await session.reloadPlugins()).toMatchObject({ errors: [] });
  expect((await session.listPlugins()).map(({ id }) => id)).toEqual(['finance']);
  expect(await session.getPluginInfo('finance')).toMatchObject({ commandCount: 1 });
  expect((await session.listPluginCommands()).map(({ pluginId, name }) => [pluginId, name])).toEqual([['finance', 'report']]);

  const ended = nextEvent(session, 'turn.ended');
  await session.activatePluginCommand(' finance ', ' report ', 'May 2026');
  await ended;

  const sent = model.request(0).userTextsSinceReply.join('\n');
  expect(sent).toContain('Write the report for May 2026.');
  expect(sent).not.toContain('$ARGUMENTS');

  await session.setPluginEnabled('finance', false);
  expect((await session.getPluginInfo('finance')).enabled).toBe(false);
  await expect(session.activatePluginCommand('finance', 'report')).rejects.toMatchObject({ code: 'request.invalid' });
  await session.removePlugin('finance');
  expect(await session.listPlugins()).toEqual([]);
  expect(model.requests('main')).toHaveLength(1);
});
