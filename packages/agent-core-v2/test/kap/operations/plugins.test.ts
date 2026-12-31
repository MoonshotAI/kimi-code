import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import {
  bootstrap,
  getPluginInfo,
  installPlugin,
  KapError,
  listPluginMarketplace,
  listPlugins,
  logSeed,
  previewPlugin,
  reloadPlugins,
  resolveLoggingConfig,
  runPluginAction,
  shutdownApp,
  type Scope,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

interface OperationFixtures {
  readonly kap: { readonly core: Scope; readonly home: TestHome; readonly catalogPath: string };
}

const HOST = { serverVersion: '1.2.3' };

const test = base.extend<HomeFixtures & OperationFixtures>({
  ...homeFixtures(),
  kap: async ({ testHome }, use) => {
    const { dataDir, home, workspace }: TestHome = testHome;
    const catalogPath = join(home, 'marketplace.json');
    const { app } = bootstrap(
      {
        homeDir: dataDir,
        osHomeDir: home,
        cwd: workspace,
        clientIdentity: stubClientIdentity,
        env: { KIMI_CODE_PLUGIN_MARKETPLACE_URL: catalogPath },
      },
      logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
    );
    await use({ core: app, home: testHome, catalogPath });
    await shutdownApp(app);
  },
});

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

async function pluginSource(home: TestHome, id: string, version: string): Promise<string> {
  const dir = join(home.home, 'sources', `${id}-${version}`);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'kimi.plugin.json'),
    JSON.stringify({
      name: id,
      version,
      description: 'A plugin for the test',
      interface: { shortDescription: 'Short', longDescription: 'Long' },
    }),
  );
  return dir;
}

test('a plugin is previewed, installed, shown, switched off and on, reloaded and removed', async ({ kap: { core, home } }) => {
  expect((await listPlugins({ core }, {}, HOST)).plugins).toEqual([]);

  const source = await pluginSource(home, 'demo-plugin', '1.0.0');
  expect(await previewPlugin({ core }, { source })).toMatchObject({ skills: [], mcp_servers: [] });
  expect((await listPlugins({ core }, {}, HOST)).plugins).toEqual([]);

  const installed = await installPlugin({ core }, { source }, HOST);
  expect(installed).toMatchObject({
    id: 'demo-plugin',
    version: '1.0.0',
    enabled: true,
    state: 'ok',
    source: 'local-path',
    short_description: 'Short',
  });
  expect((await listPlugins({ core }, {}, HOST)).plugins.map((plugin) => plugin.id)).toEqual(['demo-plugin']);
  expect(await getPluginInfo({ core }, { tail: 'demo-plugin' }, {}, HOST)).toMatchObject({
    id: 'demo-plugin',
    version: '1.0.0',
    enabled: true,
  });

  expect(await runPluginAction({ core }, { tail: 'demo-plugin:disable' })).toEqual({ ok: true });
  expect((await getPluginInfo({ core }, { tail: 'demo-plugin' }, {}, HOST)).enabled).toBe(false);
  expect(await runPluginAction({ core }, { tail: 'demo-plugin:enable' })).toEqual({ ok: true });
  expect((await getPluginInfo({ core }, { tail: 'demo-plugin' }, {}, HOST)).enabled).toBe(true);

  expect(await reloadPlugins({ core })).toEqual({ ok: true });
  expect(await runPluginAction({ core }, { tail: 'demo-plugin:reload' })).toEqual({ ok: true });

  expect(await runPluginAction({ core }, { tail: 'demo-plugin:remove' }, { delete_data: true })).toEqual({ ok: true });
  expect((await listPlugins({ core }, {}, HOST)).plugins).toEqual([]);
});

test('installing over an existing plugin is refused until overwrite is asked for', async ({ kap: { core, home } }) => {
  await installPlugin({ core }, { source: await pluginSource(home, 'demo-plugin', '1.0.0') }, HOST);
  const next = await pluginSource(home, 'demo-plugin', '2.0.0');

  const refused = await failure(installPlugin({ core }, { source: next }, HOST));
  expect(refused.code).toBe(ErrorCode.PLUGIN_ALREADY_INSTALLED);
  expect(refused.details).toMatchObject({ plugin_id: 'demo-plugin', incoming_version: '2.0.0' });
  expect((await getPluginInfo({ core }, { tail: 'demo-plugin' }, {}, HOST)).version).toBe('1.0.0');

  expect((await installPlugin({ core }, { source: next, overwrite: true }, HOST)).version).toBe('2.0.0');
});

test('what does not exist or is malformed is refused with the protocol code', async ({ kap: { core, home } }) => {
  expect((await failure(getPluginInfo({ core }, { tail: 'nope' }, {}, HOST))).code).toBe(ErrorCode.PLUGIN_NOT_FOUND);
  expect((await failure(runPluginAction({ core }, { tail: 'nope:remove' }))).code).toBe(ErrorCode.PLUGIN_NOT_FOUND);
  expect((await failure(runPluginAction({ core }, { tail: 'demo-plugin' }))).code).toBe(ErrorCode.VALIDATION_FAILED);
  expect((await failure(runPluginAction({ core }, { tail: 'demo-plugin:explode' }))).code).toBe(ErrorCode.VALIDATION_FAILED);
  expect((await failure(runPluginAction({ core }, { tail: 'demo-plugin:remove' }, { delete_data: 'yes' }))).code).toBe(
    ErrorCode.VALIDATION_FAILED,
  );

  expect((await failure(installPlugin({ core }, { source: '' }, HOST))).code).toBe(ErrorCode.VALIDATION_FAILED);
  expect((await failure(installPlugin({ core }, { source: 'relative/dir' }, HOST))).code).toBe(ErrorCode.VALIDATION_FAILED);
  expect((await failure(installPlugin({ core }, { source: join(home.home, 'no-such-dir') }, HOST))).code).toBe(
    ErrorCode.FS_PATH_NOT_FOUND,
  );
  expect(
    (await failure(installPlugin({ core }, { source: '/tmp/demo', marketplace_id: 'demo-plugin' }, HOST))).code,
  ).toBe(ErrorCode.VALIDATION_FAILED);
  expect((await failure(previewPlugin({ core }, {}))).code).toBe(ErrorCode.VALIDATION_FAILED);
});

test('the marketplace is listed with what is installed, and a catalog that cannot be read is reported', async ({
  kap: { core, home, catalogPath },
}) => {
  const unavailable = await failure(listPluginMarketplace({ core }));
  expect(unavailable.code).toBe(ErrorCode.INTERNAL_ERROR);
  expect(unavailable.message).toMatch(/^Plugin marketplace is unavailable: /);

  await writeFile(
    catalogPath,
    JSON.stringify({
      plugins: [
        { id: 'demo-plugin', displayName: 'Demo Plugin', version: '2.0.0', source: 'https://cdn.example.test/demo.zip' },
        { id: 'other-plugin', displayName: 'Other Plugin', version: '1.0.0', source: 'https://cdn.example.test/other.zip' },
      ],
    }),
  );
  const listed = await listPluginMarketplace({ core }, {}, {
    customMarketplaces: async () => [{ id: 'extra', plugin_id: 'host-plugin', title: 'Extra', url: 'https://example.test/extra.json', entries: [] }],
  });
  expect(listed.entries.map((entry) => entry.id)).toEqual(['demo-plugin', 'other-plugin']);
  expect(listed.entries[0]).toMatchObject({ display_name: 'Demo Plugin', version: '2.0.0', tier: 'third-party' });
  expect(listed.entries[0]?.installed).toBeUndefined();
  expect(listed.custom_marketplaces).toEqual([{ id: 'extra', plugin_id: 'host-plugin', title: 'Extra', url: 'https://example.test/extra.json', entries: [] }]);

  await installPlugin({ core }, { source: await pluginSource(home, 'unlisted-plugin', '1.0.0') }, HOST);
  const again = await listPluginMarketplace({ core });
  expect(again.entries.map((entry) => entry.id)).toEqual(['demo-plugin', 'other-plugin']);
  expect(again.custom_marketplaces).toBeUndefined();
});
