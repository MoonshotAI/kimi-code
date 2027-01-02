import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';

import { useFileWatching } from '@moonshot-ai/testkit/vitest/preset';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { FSWatcher } from 'chokidar';
import { join, normalize } from 'pathe';
import { expect, test as base, vi } from 'vitest';

import { logSeed, resolveLoggingConfig } from '#/_base/log/logConfig';
import { DEFAULT_PERMISSION_MODE_SECTION } from '#/features/permission/agent/permissionMode/configSection';
import { bootstrap } from '#/app/composition/bootstrap';
import { IConfigService } from '#/app/config/config';
import { isWatchEnabled, setWatchEnabled, WATCH_ENV } from '#human/utils/watch';
import { stubClientIdentity } from '../bootstrap/stubs';

useFileWatching();

const test = base.extend<HomeFixtures>(homeFixtures());

for (const { setting, override, enabled } of [
  { setting: undefined, override: undefined, enabled: true },
  { setting: false, override: undefined, enabled: false },
  { setting: false, override: 'on', enabled: true },
  { setting: true, override: 'off', enabled: false },
]) {
  test(`config file monitoring with watch.enabled=${setting ?? 'unset'} and ${WATCH_ENV}=${override ?? 'unset'}`, async ({ testHome }) => {
    const homeDir = testHome.dataDir;
    const file = join(homeDir, 'config.toml');
    const env = { [WATCH_ENV]: override };
    const section = setting === undefined ? '' : `[watch]\nenabled = ${setting}\n`;
    const writeMode = (mode: string) => writeFile(file, `default_permission_mode = "${mode}"\n${section}`);
    await writeMode('manual');

    const previous = isWatchEnabled();
    const add = vi.spyOn(FSWatcher.prototype, 'add');
    const start = () => bootstrap(
      { homeDir, osHomeDir: testHome.home, cwd: testHome.workspace, clientIdentity: stubClientIdentity, env },
      logSeed(resolveLoggingConfig({ homeDir, env })),
    ).app;
    let app = start();
    try {
      const config = app.accessor.get(IConfigService);
      const index = add.mock.calls.findIndex(([paths]) => [paths].flat().some((path) => normalize(path) === file));
      const registration = add.mock.results[index];
      const ready = registration?.type === 'return' ? once(registration.value, 'ready') : undefined;
      await Promise.all([config.ready, ready]);
      expect(ready !== undefined).toBe(enabled);
      expect(isWatchEnabled()).toBe(enabled);
      expect(config.get(DEFAULT_PERMISSION_MODE_SECTION)).toBe('manual');

      await writeMode('auto');
      await expect.poll(() => config.get(DEFAULT_PERMISSION_MODE_SECTION), { timeout: 5000 }).toBe(enabled ? 'auto' : 'manual');

      app.dispose();
      await app.instantiation.disposeAsync();
      app = start();
      const restarted = app.accessor.get(IConfigService);
      await restarted.ready;
      expect(restarted.get(DEFAULT_PERMISSION_MODE_SECTION)).toBe('auto');
    } finally {
      add.mockRestore();
      setWatchEnabled(previous);
      app.dispose();
      await app.instantiation.disposeAsync();
    }
  });
}
